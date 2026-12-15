import type { BatchJob } from '../run/run.model';

/**
 * Producer side of the orchestration. BullMQ implements it in production;
 * tests use an in-process queue. Job ids are deterministic (run id / batch
 * id) so re-enqueueing after a crash is deduplicated by the queue.
 */
export interface WorkQueue {
  enqueueDispatch(runId: string): Promise<void>;
  enqueueBatch(job: BatchJob): Promise<void>;
}
export const WORK_QUEUE = Symbol('WORK_QUEUE');

/** Context the queue hands to handlers: for logs, quarantine and retries. */
export interface JobContext {
  jobId: string;
  /** 1-based attempt number. */
  attempt: number;
  maxAttempts: number;
}
