import { DependencyError } from '../core/errors';
import type { JobContext } from '../core/ports/work-queue.port';

export type FailureDecision =
  | { action: 'retry' }
  /** unrecoverable: skip remaining attempts (retrying a bug cannot help). */
  | { action: 'dead-letter'; unrecoverable: boolean };

/**
 * What to do when a job throws.
 *  - DependencyError: transient by nature -> retry with backoff until the
 *    attempts are exhausted, then dead-letter.
 *  - anything else: a bug or a bad deployment -> dead-letter now.
 * (Bad data never throws; the pipeline quarantines it.)
 */
export function decideOnFailure(error: unknown, ctx: JobContext): FailureDecision {
  if (!(error instanceof DependencyError)) return { action: 'dead-letter', unrecoverable: true };
  if (ctx.attempt >= ctx.maxAttempts) return { action: 'dead-letter', unrecoverable: false };
  return { action: 'retry' };
}
