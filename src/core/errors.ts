/**
 * Two failure families, handled very differently:
 *
 *  - Bad DATA never throws: it becomes a Rejection (quarantine) and the batch
 *    continues. See core/pipeline.
 *  - A broken DEPENDENCY (Mongo, Redis, ...) throws DependencyError. The job
 *    fails fast, BullMQ retries it with exponential backoff, and if it keeps
 *    failing the batch is dead-lettered and surfaced on the run.
 */
export interface ErrorContext {
  runId?: string;
  jobId?: string;
  batchId?: string;
  sourceCollection?: string;
  sourceId?: string;
  [key: string]: unknown;
}

export class DependencyError extends Error {
  override readonly name = 'DependencyError';
  constructor(
    readonly dependency: string,
    message: string,
    readonly context: ErrorContext = {},
    override readonly cause?: unknown,
  ) {
    super(`[${dependency}] ${message}`);
  }
}

export class NotFoundError extends Error {
  override readonly name = 'NotFoundError';
}

export class InvalidRequestError extends Error {
  override readonly name = 'InvalidRequestError';
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
