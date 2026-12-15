import { Inject, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { DependencyError } from '../core/errors';
import { WORK_QUEUE, WorkQueue } from '../core/ports/work-queue.port';
import type { BatchJob } from '../core/run/run.model';

/**
 * Queue topology:
 *   factory-dispatch     one job per run (jobId = runId): pages sources, enqueues batches
 *   factory-batches      one job per id range (jobId = batchId): transform + write
 *   factory-dead-letter  batches that exhausted retries (no consumer; inspect / replay)
 */
export const QUEUE_NAMES = {
  dispatch: 'factory-dispatch',
  batches: 'factory-batches',
  deadLetter: 'factory-dead-letter',
} as const;

export const REDIS = Symbol('REDIS');

@Injectable()
export class FactoryQueues implements OnApplicationShutdown {
  readonly dispatch: Queue;
  readonly batches: Queue;
  readonly deadLetter: Queue;

  constructor(@Inject(REDIS) connection: IORedis, @Inject(APP_CONFIG) config: AppConfig) {
    const defaultJobOptions = {
      attempts: config.JOB_ATTEMPTS,
      backoff: { type: 'exponential' as const, delay: config.JOB_BACKOFF_MS },
      // Completed jobs are cheap to forget: the Mongo batch ledger is the source of truth.
      removeOnComplete: { age: 24 * 3600, count: 50_000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    };
    this.dispatch = new Queue(QUEUE_NAMES.dispatch, { connection, defaultJobOptions });
    this.batches = new Queue(QUEUE_NAMES.batches, { connection, defaultJobOptions });
    this.deadLetter = new Queue(QUEUE_NAMES.deadLetter, {
      connection,
      defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([this.dispatch.close(), this.batches.close(), this.deadLetter.close()]);
  }
}

@Injectable()
export class BullmqWorkQueue implements WorkQueue {
  constructor(private readonly queues: FactoryQueues) {}

  async enqueueDispatch(runId: string): Promise<void> {
    await this.add(() => this.queues.dispatch.add('dispatch', { runId }, { jobId: runId }), { runId });
  }

  /** jobId = batchId: re-enqueueing the same batch after a dispatcher crash is a no-op. */
  async enqueueBatch(job: BatchJob): Promise<void> {
    await this.add(() => this.queues.batches.add('batch', job, { jobId: job.batchId }), {
      runId: job.runId,
      batchId: job.batchId,
    });
  }

  private async add(fn: () => Promise<unknown>, context: Record<string, string>) {
    try {
      await fn();
    } catch (e) {
      throw new DependencyError('redis', `enqueue failed: ${(e as Error).message}`, context, e);
    }
  }
}

@Module({
  providers: [
    {
      provide: REDIS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        // maxRetriesPerRequest: null is required by BullMQ for blocking connections.
        const redis = new IORedis(config.REDIS_URL, { maxRetriesPerRequest: null });
        // ioredis reconnects on its own; surface the outage (GET /health reports it too).
        const log = new Logger('Redis');
        redis.on('error', (e) => log.warn({ msg: 'redis connection error', error: e.message }));
        return redis;
      },
    },
    FactoryQueues,
    { provide: WORK_QUEUE, useClass: BullmqWorkQueue },
  ],
  exports: [REDIS, FactoryQueues, WORK_QUEUE],
})
export class QueueModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: IORedis) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => undefined);
  }
}
