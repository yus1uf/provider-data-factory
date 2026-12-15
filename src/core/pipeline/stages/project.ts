import type { CanonicalRecord } from '../../model/canonical';
import { entityDefinition } from '../../model/entities';
import type { WriteOp } from '../../ports/catalog-writer.port';

/**
 * Stage 5 — project canonical records onto persistence-neutral write
 * operations (natural key, owned fields, guard, snapshot role). Pure.
 */
export function project(records: CanonicalRecord[]): WriteOp[] {
  return records.map((r) => (entityDefinition(r.entity) as { project(r: CanonicalRecord): WriteOp }).project(r));
}
