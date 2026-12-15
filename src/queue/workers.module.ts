import { Inject, Injectable, Logger, Module, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Job, UnrecoverableError, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { DependencyError, errorMessage } from '../core/errors';
import type { JobContext } from '../core/ports/work-queue.port';
import type { BatchJob } from '../core/run/run.model';
import { BatchProcessorService } from '../factory/batch-processor.service';
import { DispatcherService } from '../factory/dispatcher.service';
import { FactoryModule } from '../factory/factory.module';
import { FactoryQueues, QUEUE_NAMES, QueueModule, REDIS } from './queue.module';
import { decideOnFailure } from './retry-policy';

const contextOf = (job: Job): JobContext => ({
  jobId: String(job.id),
  attempt: job.attemptsMade + 1,
  maxAttempts: job.opts.attempts ?? 1,
});

/**
 * Retry policy, decided per error:
 *  - DependencyError (Mongo/Redis trouble): retry with exponential backoff;
 *    on the last attempt, dead-letter the batch so the run can still finish.
 *  - anything else is a bug or bad config: retrying cannot help, so the
 *    batch is dead-lettered immediately (UnrecoverableError skips retries).
 * Bad DATA never reaches here — the pipeline quarantines it and carries on.
 */
@Injectable()
export class FactoryWorkers implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(FactoryWorkers.name);
  private workers: Worker[] = [];

  constructor(
    @Inject(REDIS) private readonly connection: IORedis,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly queues: FactoryQueues,
    private readonly dispatcher: DispatcherService,
    private readonly batches: BatchProcessorService,
  ) {}

  onApplicationBootstrap(): void {
    const common = {
      connection: this.connection,
      lockDuration: this.config.JOB_LOCK_MS,
      // A job whose worker died is picked up again once its lock expires.
      maxStalledCount: 3,
    };
    const dispatch = new Worker<{ runId: string }>(QUEUE_NAMES.dispatch, (job) => this.runDispatch(job), {
      ...common,
      concurrency: 2,
    });
    const batch = new Worker<BatchJob>(QUEUE_NAMES.batches, (job) => this.runBatch(job), {
      ...common,
      concurrency: this.config.WORKER_CONCURRENCY,
    });
    for (const w of [dispatch, batch]) {
      w.on('stalled', (jobId) => this.log.warn({ msg: 'job stalled, will be re-processed', queue: w.name, jobId }));
      w.on('error', (err) => this.log.error({ msg: 'worker error', queue: w.name, error: err.message }));
    }
    this.workers = [dispatch, batch];
    this.log.log({ msg: 'workers started', concurrency: this.config.WORKER_CONCURRENCY, attempts: this.config.JOB_ATTEMPTS });
  }

  async onApplicationShutdown(): Promise<void> {
    // close() waits for in-flight jobs to finish (graceful); a hard kill is covered by stalled-job recovery.
    await Promise.allSettled(this.workers.map((w) => w.close()));
  }

  private async runDispatch(job: Job<{ runId: string }>): Promise<void> {
    const ctx = contextOf(job);
    try {
      await this.dispatcher.dispatch(job.data.runId, ctx);
    } catch (e) {
      const decision = decideOnFailure(e, ctx);
      this.log[decision.action === 'retry' ? 'warn' : 'error']({
        msg: decision.action === 'retry' ? 'dispatch failed, will retry' : 'dispatch failed permanently',
        runId: job.data.runId,
        jobId: ctx.jobId,
        attempt: ctx.attempt,
        error: errorMessage(e),
      });
      if (decision.action === 'dead-letter') {
        await this.dispatcher.onExhausted(job.data.runId, ctx, errorMessage(e)).catch((err) =>
          this.log.error({ msg: 'could not mark run failed', runId: job.data.runId, error: errorMessage(err) }),
        );
        if (decision.unrecoverable) throw new UnrecoverableError(errorMessage(e));
      }
      throw e;
    }
  }

  private async runBatch(job: Job<BatchJob>): Promise<void> {
    const ctx = contextOf(job);
    try {
      await this.batches.process(job.data, ctx);
    } catch (e) {
      const decision = decideOnFailure(e, ctx);
      this.log[decision.action === 'retry' ? 'warn' : 'error']({
        msg: decision.action === 'retry' ? 'batch failed, will retry' : 'batch failed permanently',
        runId: job.data.runId,
        jobId: ctx.jobId,
        batchId: job.data.batchId,
        attempt: ctx.attempt,
        maxAttempts: ctx.maxAttempts,
        error: errorMessage(e),
        context: e instanceof DependencyError ? e.context : undefined,
      });
      if (decision.action === 'dead-letter') {
        await this.deadLetter(job, ctx, errorMessage(e));
        if (decision.unrecoverable) throw new UnrecoverableError(errorMessage(e));
      }
      throw e;
    }
  }

  private async deadLetter(job: Job<BatchJob>, ctx: JobContext, error: string): Promise<void> {
    try {
      await this.queues.deadLetter.add(
        'batch',
        { job: job.data, error, attempts: ctx.attempt, failedAt: new Date().toISOString() },
        { jobId: job.data.batchId },
      );
      await this.batches.onExhausted(job.data, ctx, error);
    } catch (err) {
      // The batch stays "pending" in the ledger and the job stays in BullMQ's failed set.
      this.log.error({ msg: 'dead-lettering failed', batchId: job.data.batchId, error: errorMessage(err) });
    }
  }
}

/** Consumers. Only loaded when APP_ROLE is "all" or "worker". */
@Module({
  imports: [QueueModule, FactoryModule],
  providers: [FactoryWorkers],
})
export class WorkersModule {}
