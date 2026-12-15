# Architecture

The data model and its rationale are in [ANALYSIS.md](ANALYSIS.md). This page
covers how data moves: module boundaries, the pipeline, the provider seam,
queue topology, and the mechanics of idempotency and resumability.

## Module map

```
src/
  core/                      framework-free; no Nest, no Mongo, no BullMQ imports
    model/                   canonical entities (zod) + natural keys, merge & projection rules
    mapping/                 declarative mapping language + interpreter + normalisers
    pipeline/                stages (validate, normalise, map, deduplicate, project) + runner
    provider/                ProviderAdapter interface (THE SEAM) + registry
    ports/                   SourceReader, CatalogWriter, RunStore, QuarantineStore, WorkQueue
    run/                     run/batch model, counter derivation (summarise)
  providers/xbyte/           envelope schemas + declarative mappings for xbyte/talabat
  source/                    SourceReader -> Mongo (raw DB, read-only, cursor streaming)
  catalog/                   CatalogWriter -> Mongo (guarded upserts, snapshot sweep) + indexes
  runs/                      run ledger stores + RunsService + thin controller (POST/GET /runs…)
  factory/                   use-cases: DispatcherService, BatchProcessorService, RunFinalizer
  queue/                     BullMQ queues (producer), workers (consumer), retry policy, DLQ
  health/                    GET /health (Mongo raw, Mongo domain, Redis)
  config/                    zod env schema; boot fails on invalid config
```

Dependencies point inwards: `factory` uses `core/ports`. `source`, `catalog`,
`runs` and `queue` implement those ports. Nothing in `core` imports an adapter.
Swapping the driver means re-implementing four small classes (`MongoSourceReader`,
`MongoCatalogWriter`, `MongoRunStore`, `MongoQuarantineStore`), and no
transformer changes. Controllers only translate HTTP. `APP_ROLE` (`all` | `api`
| `worker`) decides whether a process also runs the BullMQ workers.

## The pipeline

```mermaid
flowchart LR
  R[(raw doc)] --> V[validate<br/>envelope schema<br/>+ provider classify]
  V -- skip / fail --> Q[(quarantine)]
  V --> N[normalise<br/>NFC, whitespace,<br/>'' -> null]
  N --> M[map<br/>declarative extracts<br/>+ canonical schema]
  M -- bad element --> Q
  M --> D[deduplicate<br/>latest wins,<br/>same-doc merge]
  D --> P[project<br/>WriteOps]
  P --> W[(CatalogWriter)]
```

`transformBatch()` in [src/core/pipeline/pipeline.ts](src/core/pipeline/pipeline.ts) is
pure and deterministic: no I/O, no clock, no randomness. Each stage is its own
module with its own tests.

| Stage | Input → output | Fails how |
|---|---|---|
| validate | raw → raw | zod envelope violation: **failed**. Provider soft error ("not a restaurant page", empty page): **skipped** |
| normalise | raw → raw' | never (pure structural cleanup) |
| map | raw' → canonical records | per **element**: one bad item is quarantined with its JSON path, and its siblings continue. Canonical zod schema is the second boundary |
| deduplicate | records → records | never. Superseded duplicates are counted as skipped; same-document duplicates are merged (virtual-category items) |
| project | records → `WriteOp[]` | never |

A crash inside a transform (a bug) is contained to its document and
quarantined as `transform crashed`, so one poison document can't fail its batch.

## The seam: adding a provider

A provider is a `ProviderAdapter`
([src/core/provider/provider-adapter.ts](src/core/provider/provider-adapter.ts)):

```ts
{ id: 'xbyte', sources: [{
    name: 'menus', collection: 'xbyte-raw-menus',
    envelope: MenusEnvelope,                     // zod, structure only
    classify: raw => ({ action: 'skip', reason }) | { action: 'process' },
    observedAt: { from: '$.createdAt', pipe: ['toDate'] },
    context: { currency: { from: '$.params.restaurant_url', pipe: [['urlPathSegment', 0], ['mapTo', CURRENCY_BY_SLUG]] } },
    extracts: [{
      entity: 'menuItem',
      unwind: [{ path: '$.payload.results', as: 'r' }, { path: 'r.category', as: 'c' }, { path: 'c.items', as: 'i' }],
      fields: {
        itemId: { from: 'i.item_id', pipe: ['toInt'] },
        price:  money('i.price', '$ctx.currency'),
        tags:   { from: 'c.category_name', pipe: [['mapTo', VIRTUAL_CATEGORY_TAGS, null], 'toList'] },
        …
}}]}]}
```

The mapping is **data**: paths, coercion pipes, predicates, and helpers for
multi-input values (`money`, `geoPoint`). The engine
([src/core/mapping/engine.ts](src/core/mapping/engine.ts)) interprets it. One
escape hatch exists: `compute`, a pure function, used once for the
outletCode cross-check. Onboarding a second provider means adding
`src/providers/<id>/` (envelopes + adapter) and one line in
[providers.module.ts](src/providers/providers.module.ts). The engine, the
canonical model, persistence, queue and API stay untouched.

## Writes: idempotent and independent of order

`project()` turns each canonical record into a persistence-neutral `WriteOp`
(natural key, owned fields, optional guard, optional snapshot role).
[MongoCatalogWriter](src/catalog/mongo-catalog-writer.ts) executes these as
unordered bulk **upserts on unique natural keys**.

* **Last-writer-wins guard.** A guarded op applies only if the stored
  `(observedAt, sourceId)` is older than or equal to its own. If it's older,
  the filter misses, the upsert tries to insert, and the unique index rejects it
  (`E11000`), which is how a stale write is detected without a read. Because two
  workers can race to insert the same new key, a duplicate-key loser is retried
  once before it's classified as stale.
* **Commutative edges.** `restaurant_areas` only does `$min firstSeenAt` /
  `$max lastSeenAt`, so any order and any replay gives the same result. The
  edge entity is marked `accumulatesObservations`. When the deduplicate stage
  collapses several sightings of an edge in one batch, it keeps the earliest
  as `firstObservedAt`, so `firstSeenAt` doesn't depend on which documents
  shared a batch. The integration tests compare batch size 1 with batch size 100.
* **Menu snapshots.** A restaurant profile is the parent of its items. Items of
  an accepted snapshot are written `active: true`. Items of a stale snapshot
  are still written (guarded) as `active: false`. After each snapshot, items
  older than the outlet's **currently stored** snapshot are swept to
  `active: false`. Result: every item holds the values of the newest snapshot
  that listed it, and it's active only if the newest snapshot of its outlet
  lists it, whatever the processing order or concurrency. Integration tests
  check this with fifo vs lifo processing.
* No wall-clock values in domain documents, so a replay is byte-identical.
  Running the full real sample twice gives `inserted 0, updated 0` on the
  second run and an identical database.

## Queue topology (BullMQ)

```mermaid
flowchart LR
  API[POST /runs] -->|jobId = runId| DQ[[factory-dispatch]]
  DQ --> DW[dispatch worker<br/>concurrency 2]
  DW -->|keyset-page _id ranges<br/>jobId = runId.source.seq| BQ[[factory-batches]]
  DW -. checkpoint cursor .-> RUNS[(factory_runs)]
  BQ --> BW[batch workers<br/>WORKER_CONCURRENCY]
  BW --> CAT[(catalog collections)]
  BW --> LEDGER[(factory_batches<br/>factory_quarantine)]
  BW -->|attempts exhausted| DLQ[[factory-dead-letter]]
```

* **Jobs carry id ranges, not documents**: `{collection, afterId, upToId}`.
  The dispatcher pages `_id` with a keyset cursor (`_id > lastId`, sorted,
  `_id`-only projection), and the worker streams its own range with a cursor in
  `CURSOR_BATCH_SIZE` chunks. Nothing loads a collection into memory.
* **Retries**: `JOB_ATTEMPTS` with exponential backoff from `JOB_BACKOFF_MS`.
  The policy ([retry-policy.ts](src/queue/retry-policy.ts)) is per error type:
  a `DependencyError` (Mongo or Redis trouble) is retried; anything else is a
  bug, so it's dead-lettered immediately with `UnrecoverableError`. Bad data
  never throws, because the pipeline quarantines it.
* **Dead letters**: when a batch exhausts its attempts it's added to
  `factory-dead-letter` (with payload and error), marked `dead_lettered` in
  the ledger, and recorded in quarantine with its id range. The run still
  finishes, as `completed_with_errors`. Re-running is safe because writes are
  idempotent.
* **Concurrency**: `WORKER_CONCURRENCY` per process, and processes scale
  horizontally (`APP_ROLE=worker`, `docker compose --profile scale up --scale worker=N`).

## Runs: counters, resumability, completion

* `factory_runs` holds status (`queued → running → completed |
  completed_with_errors | failed`), options, timings, dispatcher checkpoints,
  final summary and an error sample.
* `factory_batches` is the ledger: one document per batch with
  `status`, `counters` (read / transformed / written / skipped / failed / merged,
  write tally, reasons, per-entity), timings (read / transform / write ms) and attempts.
* **Run counters are derived from the ledger, not incremented.** A batch that
  is retried after a crash overwrites its own record, so its counts can never be
  doubled. `GET /runs/:id` derives live counters while a run is in flight.
* **Resumability**:
  * *Dispatcher killed*: its job is retried and continues from the checkpointed
    cursor. The batch it may have enqueued twice has a deterministic `jobId`,
    so BullMQ dedupes it, and `registerBatch` is an idempotent insert.
  * *Worker killed mid-batch*: BullMQ's stalled-job check
    (`JOB_LOCK_MS`, `maxStalledCount 3`) hands the job to another worker. Only
    that batch is redone. Its writes are idempotent upserts and its quarantine
    ids are content hashes. Batches already `completed` in the ledger are skipped.
  * Tested: dispatcher killed after its 3rd enqueue **and** a worker killed after
    writing but before recording a batch. The run completes, counts every
    document exactly once, re-runs only the in-flight batch, and ends in the
    same state as a clean run.
* **Completion**: after each batch (and at the end of dispatch) the finalizer
  checks `dispatch.done && terminalBatches == totalBatches`, then makes one
  conditional status transition. That's safe to call from any number of workers.

## Errors and observability

* Bad document: a `Rejection` with `kind` (`failed`/`skipped`), `stage`,
  `reason` (low-cardinality, so it can be counted), `details` (the specific
  issues), `sourceCollection`, `sourceId`, `sourcePath`, `entity`, plus
  `runId`, `jobId`, `batchId`. Served by `GET /runs/:id/errors?kind=&page=&pageSize=`.
* Broken dependency: `DependencyError(dependency, message, context)` that fails
  the job fast, is retried, logged with `runId/jobId/batchId`, and dead-lettered
  if it persists.
* Logs are structured JSON (pino via `nestjs-pino`). Every factory log line
  carries `runId`, and job-level lines also carry `jobId`, `batchId` and `attempt`.
