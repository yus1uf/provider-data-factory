import { DependencyError, ErrorContext } from '../../core/errors';

export const DUPLICATE_KEY = 11000;

/** Run a driver call; any failure becomes a retryable DependencyError with context. */
export async function mongoCall<T>(what: string, context: ErrorContext, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DependencyError) throw e;
    throw new DependencyError('mongo', `${what}: ${(e as Error).message}`, context, e);
  }
}
