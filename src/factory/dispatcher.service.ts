import { Inject, Injectable, Logger } from '@nestjs/common';
import { ProviderRegistry } from '../core/provider/provider-registry';
import { RUN_STORE, RunStore } from '../core/ports/run-store.port';
import { SOURCE_READER, SourceReader } from '../core/ports/source-reader.port';
import { JobContext, WORK_QUEUE, WorkQueue } from '../core/ports/work-queue.port';
import { BatchJob, SourceCursor, TERMINAL_RUN_STATUSES } from '../core/run/run.model';
import { RunFinalizer } from './run-finalizer.service';

export const batchIdOf = (runId: string, source: string, seq: number) => `${runId}.${source}.${seq}`;

/**
 * Pages each source by _id (keyset pagination over an index, never skip) and
 * enqueues one job per page. Jobs carry an id RANGE, not documents, so a job
 * is tiny and the worker streams its own documents.
 *
 * Resumable: the cursor is checkpointed after every enqueue. If the dispatcher
 * dies, its job is retried and continues from the checkpoint; the batch it
 * may have enqueued twice has a deterministic id and is deduplicated.
 */
@Injectable()
export class DispatcherService {
  private readonly log = new Logger(DispatcherService.name);

  constructor(
    @Inject(RUN_STORE) private readonly runs: RunStore,
    @Inject(SOURCE_READER) private readonly reader: SourceReader,
    @Inject(WORK_QUEUE) private readonly queue: WorkQueue,
    private readonly registry: ProviderRegistry,
    private readonly finalizer: RunFinalizer,
  ) {}

  async dispatch(runId: string, ctx: JobContext): Promise<void> {
    const run = await this.runs.get(runId);
    if (!run) {
      this.log.warn({ msg: 'dispatch for unknown run ignored', runId, jobId: ctx.jobId });
      return;
    }
    if (TERMINAL_RUN_STATUSES.includes(run.status)) return;
    await this.runs.markRunning(runId, new Date());
    this.log.log({ msg: 'dispatch started', runId, jobId: ctx.jobId, attempt: ctx.attempt, options: run.options });

    let totalBatches = 0;
    for (const sourceName of run.options.sources) {
      const source = this.registry.source(run.options.provider, sourceName);
      let cursor: SourceCursor = run.dispatch.cursors[sourceName] ?? {
        lastId: null,
        nextSeq: 0,
        dispatchedDocs: 0,
        done: false,
      };
      if (!cursor.done) {
        const remaining = run.options.limit === null ? null : run.options.limit - cursor.dispatchedDocs;
        if (remaining === null || remaining > 0) {
          const pages = this.reader.pageIds(source.collection, {
            afterId: cursor.lastId,
            pageSize: run.options.batchSize,
            limit: remaining,
          });
          for await (const ids of pages) {
            const job: BatchJob = {
              batchId: batchIdOf(runId, sourceName, cursor.nextSeq),
              runId,
              provider: run.options.provider,
              source: sourceName,
              collection: source.collection,
              afterId: cursor.lastId,
              upToId: ids[ids.length - 1],
              seq: cursor.nextSeq,
              size: ids.length,
            };
            await this.runs.registerBatch(job, new Date());
            await this.queue.enqueueBatch(job);
            cursor = {
              lastId: job.upToId,
              nextSeq: cursor.nextSeq + 1,
              dispatchedDocs: cursor.dispatchedDocs + ids.length,
              done: false,
            };
            await this.runs.saveCursor(runId, sourceName, cursor);
          }
        }
        cursor = { ...cursor, done: true };
        await this.runs.saveCursor(runId, sourceName, cursor);
        this.log.log({
          msg: 'source dispatched',
          runId,
          jobId: ctx.jobId,
          source: sourceName,
          batches: cursor.nextSeq,
          documents: cursor.dispatchedDocs,
        });
      }
      totalBatches += cursor.nextSeq;
    }

    await this.runs.markDispatched(runId, totalBatches, new Date());
    this.log.log({ msg: 'dispatch completed', runId, jobId: ctx.jobId, totalBatches });
    await this.finalizer.maybeFinalize(runId);
  }

  /** Dispatch could not complete even after retries: the run cannot finish. */
  async onExhausted(runId: string, ctx: JobContext, error: string): Promise<void> {
    await this.runs.finish(runId, 'failed', { failure: `dispatch failed: ${error}` }, new Date());
    this.log.error({ msg: 'run failed: dispatch exhausted retries', runId, jobId: ctx.jobId, error });
  }
}
