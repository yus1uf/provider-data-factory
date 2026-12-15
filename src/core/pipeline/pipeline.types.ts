import type { CanonicalRecord, EntityKind } from '../model/canonical';
import type { WriteOp } from '../ports/catalog-writer.port';

export type StageName = 'validate' | 'normalise' | 'map' | 'deduplicate' | 'project' | 'write' | 'queue';

/** A raw document as handed over by a SourceReader. */
export interface SourceDocument {
  sourceId: string;
  raw: unknown;
}

/**
 * Anything that did not become a write, with a reason. "failed" means the
 * data is bad (quarantine); "skipped" means the provider told us there is
 * nothing to take (still recorded, never silently dropped).
 */
export interface Rejection {
  kind: 'failed' | 'skipped';
  stage: StageName;
  reason: string;
  sourceCollection: string;
  sourceId: string;
  sourcePath?: string;
  entity?: EntityKind;
  details?: string[];
}

export interface ReasonCount {
  reason: string;
  count: number;
}

/** Pure counters for one transformed batch (writes are counted later). */
export interface TransformCounters {
  /** Source documents read. */
  read: number;
  /** Canonical records produced (after dedupe). */
  transformed: number;
  /** Documents skipped by provider classification + records superseded in dedupe. */
  skipped: number;
  /** Documents / fragments quarantined. */
  failed: number;
  /** Records folded into a sibling from the same document (e.g. virtual categories). */
  merged: number;
  skippedReasons: ReasonCount[];
  failedReasons: ReasonCount[];
  byEntity: Partial<Record<EntityKind, number>>;
}

export interface TransformResult {
  records: CanonicalRecord[];
  ops: WriteOp[];
  /** Rejections to persist in quarantine. */
  rejections: Rejection[];
  counters: TransformCounters;
}
