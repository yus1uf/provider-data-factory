import { createHash } from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { transformBatch } from '../core/pipeline/pipeline';
import type { Rejection, SourceDocument } from '../core/pipeline/pipeline.types';
import { CATALOG_WRITER, CatalogWriter } from '../core/ports/catalog-writer.port';
import { QUARANTINE_STORE, QuarantineStore, RUN_STORE, RunStore } from '../core/ports/run-store.port';
import { SOURCE_READER, SourceReader } from '../core/ports/source-reader.port';
import type { JobContext } from '../core/ports/work-queue.port';
import { ProviderRegistry } from '../core/provider/provider-registry';
import type { BatchCounters, BatchJob, QuarantineEntry } from '../core/run/run.model';
import { RunFinalizer } from './run-finalizer.service';

export const quarantineIdOf = (runId: string, r: Rejection) =>
  createHash('sha1')
    .update([runId, r.sourceCollection, r.sourceId, r.sourcePath ?? '', r.stage, r.reason].join('\u0000'))
    .digest('hex');

/**
 * Processes one batch: read range -> pure pipeline -> idempotent writes ->
 * quarantine -> ledger. Every side effect is idempotent, so a batch that is
 * retried (crash, stalled worker, dependency outage) converges to the same
 * state and its counters are recorded exactly once.
 */
@Injectable()
export class BatchProcessorService {
  private readonly log = new Logger(BatchProcessorService.name);

  constructor(
    @Inject(RUN_STORE) private readonly runs: RunStore,
    @Inject(QUARANTINE_STORE) private readonly quarantine: QuarantineStore,
    @Inject(SOURCE_READER) private readonly reader: SourceReader,
    @Inject(CATALOG_WRITER) private readonly writer: CatalogWriter,
    private readonly registry: ProviderRegistry,
    private readonly finalizer: RunFinalizer,
  ) {}

  async process(job: BatchJob, ctx: JobContext): Promise<BatchCounters | null> {
    const logCtx = { runId: job.runId, jobId: ctx.jobId, batchId: job.batchId, source: job.source, attempt: ctx.attempt };
    const existing = await this.runs.getBatch(job.batchId);
    if (existing && existing.status !== 'pending') {
      this.log.log({ msg: 'batch already terminal, skipping', ...logCtx, status: existing.status });
      await this.finalizer.maybeFinalize(job.runId);
      return null;
    }
    const provider = this.registry.get(job.provider);
    const source = this.registry.source(job.provider, job.source);

    const t0 = Date.now();
    const docs: SourceDocument[] = [];
    for await (const doc of this.reader.readRange(job.collection, job)) docs.push(doc);
    const t1 = Date.now();
    const result = transformBatch(provider, source, docs);
    const t2 = Date.now();
    const report = await this.writer.apply(result.ops);
    await this.quarantine.record(result.rejections.map((r) => this.toEntry(r, job, ctx)));
    const t3 = Date.now();

    const stale = report.total.stale;
    const counters: BatchCounters = {
      ...result.counters,
      written: report.total.inserted + report.total.updated + report.total.unchanged,
      writes: report.total,
      skipped: result.counters.skipped + stale,
      skippedReasons: stale
        ? [...result.counters.skippedReasons, { reason: 'stale: newer version already stored', count: stale }]
        : result.counters.skippedReasons,
    };
    const timings = { readMs: t1 - t0, transformMs: t2 - t1, writeMs: t3 - t2, totalMs: t3 - t0 };
    await this.runs.completeBatch(job.batchId, counters, timings, ctx.attempt, new Date());
    this.log.log({
      msg: 'batch completed',
      ...logCtx,
      read: counters.read,
      transformed: counters.transformed,
      written: counters.written,
      skipped: counters.skipped,
      failed: counters.failed,
      writes: counters.writes,
      timings,
    });
    await this.finalizer.maybeFinalize(job.runId);
    return counters;
  }

  /** The batch will never succeed: park it, make it visible, let the run finish. */
  async onExhausted(job: BatchJob, ctx: JobContext, error: string): Promise<void> {
    await this.runs.deadLetterBatch(job.batchId, error, ctx.attempt, new Date());
    const rejection: Rejection = {
      kind: 'failed',
      stage: 'queue',
      reason: 'dead-lettered: batch exhausted retries',
      sourceCollection: job.collection,
      sourceId: `(${job.afterId ?? '-inf'}, ${job.upToId}]`,
      details: [error],
    };
    await this.quarantine.record([this.toEntry(rejection, job, ctx)]);
    this.log.error({ msg: 'batch dead-lettered', runId: job.runId, jobId: ctx.jobId, batchId: job.batchId, error });
    await this.finalizer.maybeFinalize(job.runId);
  }

  private toEntry(r: Rejection, job: BatchJob, ctx: JobContext): QuarantineEntry {
    return {
      ...r,
      id: quarantineIdOf(job.runId, r),
      runId: job.runId,
      batchId: job.batchId,
      jobId: ctx.jobId,
      provider: job.provider,
      createdAt: new Date(),
    };
  }
}
