import type { JobContext, WorkQueue } from '../../src/core/ports/work-queue.port';
import type { BatchJob } from '../../src/core/run/run.model';
import type { BatchProcessorService } from '../../src/factory/batch-processor.service';
import type { DispatcherService } from '../../src/factory/dispatcher.service';
import { decideOnFailure } from '../../src/queue/retry-policy';

/** Thrown by a test to simulate the worker process dying mid-job. */
export class SimulatedCrash extends Error {
  override readonly name = 'SimulatedCrash';
}

interface Pending<T> {
  id: string;
  data: T;
  attemptsMade: number;
}

/**
 * In-process stand-in for BullMQ with the semantics the factory relies on:
 * deterministic job ids dedupe re-enqueues, failures follow the same
 * retry policy as the real workers, and a SimulatedCrash leaves the job in
 * the queue untouched (like a stalled job whose worker was killed) and stops
 * draining (the process is "dead" until drain() is called again).
 */
export class InlineWorkQueue implements WorkQueue {
  private readonly dispatches = new Map<string, Pending<string>>();
  private readonly batches = new Map<string, Pending<BatchJob>>();
  private readonly seen = new Set<string>();
  readonly deadLetters: Array<{ job: BatchJob; error: string }> = [];
  private dispatcher!: DispatcherService;
  private processor!: BatchProcessorService;

  constructor(
    private readonly opts: { maxAttempts: number; order?: 'fifo' | 'lifo' } = { maxAttempts: 3 },
  ) {}

  bind(dispatcher: DispatcherService, processor: BatchProcessorService) {
    this.dispatcher = dispatcher;
    this.processor = processor;
  }

  async enqueueDispatch(runId: string): Promise<void> {
    if (!this.seen.has(runId)) this.dispatches.set(runId, { id: runId, data: runId, attemptsMade: 0 });
    this.seen.add(runId);
  }

  async enqueueBatch(job: BatchJob): Promise<void> {
    if (!this.seen.has(job.batchId)) this.batches.set(job.batchId, { id: job.batchId, data: job, attemptsMade: 0 });
    this.seen.add(job.batchId);
  }

  get pendingBatches(): number {
    return this.batches.size;
  }

  /** Run until the queue is empty. Returns false if a simulated crash stopped it. */
  async drain(): Promise<boolean> {
    for (;;) {
      const dispatch = this.dispatches.values().next().value as Pending<string> | undefined;
      if (dispatch) {
        const ok = await this.run(dispatch, this.dispatches, (ctx) => this.dispatcher.dispatch(dispatch.data, ctx), (ctx, err) =>
          this.dispatcher.onExhausted(dispatch.data, ctx, err),
        );
        if (!ok) return false;
        continue;
      }
      const queue = [...this.batches.values()];
      const next = this.opts.order === 'lifo' ? queue[queue.length - 1] : queue[0];
      if (!next) return true;
      const ok = await this.run(next, this.batches, (ctx) => this.processor.process(next.data, ctx), async (ctx, err) => {
        this.deadLetters.push({ job: next.data, error: err });
        await this.processor.onExhausted(next.data, ctx, err);
      });
      if (!ok) return false;
    }
  }

  private async run<T>(
    job: Pending<T>,
    from: Map<string, Pending<T>>,
    handler: (ctx: JobContext) => Promise<unknown>,
    exhausted: (ctx: JobContext, error: string) => Promise<void>,
  ): Promise<boolean> {
    const ctx: JobContext = { jobId: job.id, attempt: job.attemptsMade + 1, maxAttempts: this.opts.maxAttempts };
    try {
      await handler(ctx);
      from.delete(job.id);
      return true;
    } catch (e) {
      if (e instanceof SimulatedCrash) return false; // job stays queued, attempt not counted (stalled)
      const decision = decideOnFailure(e, ctx);
      if (decision.action === 'retry') {
        job.attemptsMade++;
        return true;
      }
      from.delete(job.id);
      await exhausted(ctx, (e as Error).message);
      return true;
    }
  }
}
