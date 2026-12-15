# Provider Data Factory

A NestJS service that reads raw provider dumps from a staging MongoDB, runs
them through a deterministic transformation pipeline, and writes a normalised,
indexed domain model to a second database. BullMQ orchestrates the work.

* **[ANALYSIS.md](ANALYSIS.md)**: source shapes, relationships, 16 anomalies found, the target model, indexes, trade-offs.
* **[ARCHITECTURE.md](ARCHITECTURE.md)**: module boundaries, pipeline stages, the provider seam, queue topology, idempotency and resumability.

## Quick start (Docker)

Requires Docker with Compose v2.

```bash
# 0. put the three provider dumps in ./data, named like the *.json.example
#    placeholders but ending in .json (git-ignored, see data/README.md)
# 1. Mongo + Redis + app (API and workers in one process)
docker compose up --build -d

# 2. seed the raw database (provider_raw) from ./data: idempotent
docker compose exec app npm run seed:prod

# 3. trigger a run
curl -s -X POST localhost:3000/runs -H 'content-type: application/json' -d '{}'
#    -> {"runId":"<id>","status":"queued",...}

# 4. observe
curl -s localhost:3000/runs/<id>                        # status, counters, timings, error sample
curl -s 'localhost:3000/runs/<id>/errors?kind=failed'   # paginated quarantine (also kind=skipped)
curl -s localhost:3000/health                           # Mongo raw, Mongo domain, Redis
```

To scale workers horizontally, run `docker compose --profile scale up --build -d --scale worker=3`.

`POST /runs` accepts an optional body:

```json
{ "provider": "xbyte", "sources": ["menus"], "limit": 50, "batchSize": 25 }
```

All fields are optional. `sources` defaults to all of the provider's sources,
`limit` caps the documents read per source (handy for a smoke run), and
`batchSize` sets the documents per job.

## Local development (without Docker for the app)

Needs Node 22+, plus a MongoDB and a Redis you can reach.

```bash
npm ci
cp .env.example .env          # adjust URIs; the app refuses to boot on invalid config
npm run seed                  # ./data -> MONGO_RAW_URI/MONGO_RAW_DB
npm run start:dev
```

## Tests

```bash
npm test            # everything (unit + integration)
npm run test:unit   # pure stage tests, no I/O
npm run test:int    # full pipeline against an ephemeral MongoDB (mongodb-memory-server)
npm run lint        # type-check (tsc --noEmit)
```

* **Unit tests** cover each stage (validate, normalise, map, deduplicate,
  project), the normalisers, run-counter derivation, retry policy and config.
  They use the ugly cases from the real data: CR/LF and trailing spaces in
  names, string ids, `"9.99"` fees, `"25-40 mins"`, placeholder phones,
  virtual categories, borrowed category ids, soft errors behind HTTP 200, a
  body outletCode that disagrees with its URL, and out-of-range coordinates.
* **The integration test**
  ([test/integration/factory.int-spec.ts](test/integration/factory.int-spec.ts))
  seeds a real MongoDB with the seed script and runs dispatcher → batch jobs →
  writer → ledger. It checks:
  * every document is accounted for, and the raw DB is byte-identical before and after;
  * a second run changes nothing;
  * fifo and lifo processing give the same state;
  * batch size 1 and batch size 100 give the same state;
  * a killed dispatcher and a killed worker resume without double counting or re-running finished batches;
  * a persistently failing dependency is retried, then dead-lettered while the run still completes;
  * bad documents land in quarantine with run, job, batch, source id and JSON path.
* Fixtures in `test/fixtures/` are excerpts of the real dumps with the API key redacted.

The integration test uses an in-process queue with the **same retry policy
function** as the BullMQ workers ([src/queue/retry-policy.ts](src/queue/retry-policy.ts)).
BullMQ itself runs in docker compose.

## What a run over the full sample does

Here is the factory run twice over the complete sample (578 documents) with
`batchSize 50`. These are the counters from `GET /runs/:id`:

| | run 1 | run 2 (same input) |
|---|---|---|
| read (documents) | 578 | 578 |
| transformed (canonical records) | 31,225 | 31,225 |
| inserted / updated / unchanged | 30,925 / ~158* / 0 | **0 / 0** / 31,071 |
| stale (older duplicate already stored) | ~142* | 154 |
| skipped: provider "not a restaurant page" | 155 | 155 |
| skipped: empty listing page | 2 | 2 |
| skipped: superseded duplicates | 5,836 | 5,836 |
| merged (virtual-category occurrences) | 2,329 | 2,329 |
| failed | 0 | 0 |

This produces 697 `areas`, 647 `restaurants` (345 with a full menu profile),
808 `restaurant_areas`, and 28,773 `menu_items` (2,266 tagged `featured` or `offer`).
The domain database is identical after both runs. The 154 "stale" records on
run 2 are older observations of keys that appear in more than one batch, and
the guard correctly refuses them.

\* On a first run, updated + stale is always 300, but how those 300 split
depends on which batch reaches a key first. When an older observation lands
first it is inserted and then updated; when it lands second it is refused as
stale. The final state is the same either way. A run with `batchSize 5` and a
worker container killed mid-run (`docker kill`) also ends with
`inserted 0, updated 0`.

## Decisions (the short version)

1. **Identity comes from the platform, not the scraper.** Keys are `(platform, talabat id)`,
   and the provider is provenance. A second vendor scraping talabat converges on
   the same documents.
2. **The outlet code comes from the URL** in both listing and menu documents, because the
   listing has no other id. A menu whose body disagrees with its URL is rejected.
3. **Virtual categories ("Picks for you 🔥", "Offers") become tags**, and categories
   are keyed by name, because provider category ids are borrowed item ids.
4. **Categories are embedded, items get their own collection, and outlet↔area is an edge
   collection.** The reasons are in ANALYSIS.md §4.
5. **Last-writer-wins by `(observedAt, sourceId)`** enforced in the write itself
   (guarded upsert + unique index), so batches and workers can run in any order.
6. **Menus are snapshots.** Items that disappear are deactivated, never deleted.
7. **Jobs carry `_id` ranges, not documents. Counters are derived from a batch ledger,
   not incremented.** This is what makes retries and crash recovery safe.
8. **Bad data is quarantined and the run continues; broken dependencies throw.** The
   failing job is retried with backoff and dead-lettered if it keeps failing.
9. **The native MongoDB driver sits behind ports, rather than Mongoose.** The pipeline
   never sees a driver type, and indexes are declared explicitly in
   [catalog.indexes.ts](src/catalog/catalog.indexes.ts).
10. **The raw dumps are not committed.** They contain the provider's live API key.

## Known gaps

* **Dead-lettering can itself fail.** If Mongo is down at the exact moment a
  batch is dead-lettered, the batch stays `pending` and the run stays `running`.
  The job is still visible in BullMQ's failed set. A periodic reconciler should
  close these.
* **Run summaries stream every batch record.** That's fine for ~10⁴ batches;
  at 10⁶ I would pre-aggregate per source.
* **Quarantine pagination uses skip/limit.** A keyset cursor would be better at scale.
* **No run-level lock.** Two concurrent runs over the same source are safe (guards)
  but waste work.
* **Read-only is enforced by code, not by credentials.** The reader only issues
  `find`, with `secondaryPreferred`. Production should connect with a read-only Mongo user.
* **The DLQ has no replay endpoint.** Replay means starting a new run, which is
  idempotent but reprocesses everything.
* **Some modelling stops where the data stops.** Areas have no city or emirate,
  there is no brand hierarchy above outlets, and no item options or modifiers.
  The data doesn't carry them.
* **Inactive menu items are never purged.**
* **No BullMQ end-to-end test against a real Redis.** The integration test uses
  an in-process queue with the same retry policy.

## With another week

1. A Testcontainers suite (Mongo + Redis) running the real BullMQ workers, including
   `kill -9` of a worker container mid-run.
2. Incremental runs: only read raw documents newer than the last successful run's
   high-water mark (`createdAt` index on the raw side).
3. A reconciler job: re-drive `pending` batches whose BullMQ job is gone or failed, and a
   `POST /runs/:id/replay-dead-letters`.
4. Metrics (Prometheus) for throughput, queue depth and stale ratio, on top of the
   ledger counters.
5. A second provider fixture (for example a CSV-shaped vendor) to prove the seam with a
   different envelope, plus contract tests every adapter must pass.
6. Brand/vendor entity and area → city enrichment once a source for them exists;
   archival of inactive items.
