import type { EntityKind } from '../model/canonical';

/**
 * Persistence-neutral description of one idempotent write. The pipeline
 * produces these; an adapter (Mongo today) executes them. Nothing here knows
 * about Mongoose, drivers or update operators.
 */
export interface WriteOp {
  entity: EntityKind;
  /** Logical target collection name (see TARGET_COLLECTIONS). */
  collection: string;
  /** Natural key: equality fields that uniquely identify the target document. */
  key: Record<string, string | number>;
  /** Fields this source owns; overwritten when the write is accepted. */
  set: Record<string, unknown>;
  /** Fields only written when the document is first created. */
  setOnInsert?: Record<string, unknown>;
  /** Commutative timestamp bounds (order-independent, hence idempotent). */
  min?: Record<string, Date>;
  max?: Record<string, Date>;
  /**
   * Last-writer-wins guard. The write is applied only if the stored version at
   * `path` is older than (observedAt, sourceId), or equal (replay). Ordering by
   * the pair makes concurrent / out-of-order processing deterministic.
   */
  guard?: { path: string; observedAt: Date; sourceId: string };
  /**
   * Snapshot semantics: a parent (restaurant profile) owns the set of its
   * children (menu items). Children are written only if the parent write was
   * accepted, and children absent from the accepted snapshot are deactivated.
   */
  snapshot?:
    | { role: 'parent'; snapshotId: string; children: { collection: string; scope: Record<string, string | number> } }
    | { role: 'child'; snapshotId: string };
}

export interface WriteTally {
  inserted: number;
  updated: number;
  unchanged: number;
  /** Rejected by the guard: a newer version is already stored. */
  stale: number;
  /** Children deactivated because they vanished from a newer snapshot. */
  deactivated: number;
}

export interface WriteReport {
  total: WriteTally;
  byCollection: Record<string, WriteTally>;
}

export const emptyTally = (): WriteTally => ({ inserted: 0, updated: 0, unchanged: 0, stale: 0, deactivated: 0 });

export interface CatalogWriter {
  /** Must be idempotent: applying the same ops twice yields the same state. */
  apply(ops: WriteOp[]): Promise<WriteReport>;
}
export const CATALOG_WRITER = Symbol('CATALOG_WRITER');
