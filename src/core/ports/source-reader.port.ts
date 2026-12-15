import type { SourceDocument } from '../pipeline/pipeline.types';

/**
 * Read-only access to raw provider collections. Implementations must stream
 * (cursor + bounded batch size) and must never write to the source.
 * Ids are opaque strings to the core; adapters convert to native ids.
 */
export interface SourceReader {
  /** Yield consecutive pages of ids, ascending, starting after `afterId`. */
  pageIds(
    collection: string,
    opts: { afterId: string | null; pageSize: number; limit: number | null },
  ): AsyncIterable<string[]>;
  /** Stream the documents of the half-open id range (afterId, upToId]. */
  readRange(collection: string, range: { afterId: string | null; upToId: string }): AsyncIterable<SourceDocument>;
}
export const SOURCE_READER = Symbol('SOURCE_READER');
