import type { CanonicalRecord, EntityKind } from '../../model/canonical';
import { entityDefinition } from '../../model/entities';

export interface DedupeOutcome {
  records: CanonicalRecord[];
  /** Records dropped because a newer observation of the same key exists. */
  superseded: number;
  /** Records folded into a sibling from the same source document. */
  merged: number;
}

/** Total order on observations: later observedAt wins, sourceId breaks ties. */
export function compareObservations(a: CanonicalRecord, b: CanonicalRecord): number {
  const t = a.provenance.observedAt.getTime() - b.provenance.observedAt.getTime();
  if (t !== 0) return t;
  return a.provenance.sourceId < b.provenance.sourceId ? -1 : a.provenance.sourceId > b.provenance.sourceId ? 1 : 0;
}

/**
 * Stage 4 — collapse records sharing a natural key within a batch.
 *  - Across documents: keep the latest observation (deterministic total order),
 *    count the rest as superseded. The store applies the same rule across
 *    batches (guarded upserts), so batch boundaries do not change the outcome.
 *  - Within one document: merge with the entity's policy (e.g. a menu item
 *    listed under both a real and a virtual category becomes one item + tag).
 * Output order = first occurrence order, so the result is input-deterministic.
 */
export function deduplicate(records: CanonicalRecord[]): DedupeOutcome {
  const groups = new Map<string, CanonicalRecord[]>();
  for (const r of records) {
    const def = entityDefinition(r.entity as EntityKind) as { naturalKey(d: unknown): string };
    const key = `${r.entity}|${def.naturalKey(r.data)}`;
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }

  const out: CanonicalRecord[] = [];
  let superseded = 0;
  let merged = 0;
  for (const group of groups.values()) {
    if (group.length === 1) {
      out.push(group[0]);
      continue;
    }
    const latest = group.reduce((best, r) => (compareObservations(r, best) > 0 ? r : best));
    const winners = group.filter((r) => compareObservations(r, latest) === 0);
    superseded += group.length - winners.length;
    const def = entityDefinition(latest.entity) as {
      mergeSameSource?: (d: unknown[]) => unknown;
      accumulatesObservations?: boolean;
    };
    // For accumulating entities the superseded records still carry information
    // (when the key was first seen). Keep it, or the outcome would depend on
    // which documents happened to share a batch.
    const earliest = Math.min(...group.map((r) => (r.provenance.firstObservedAt ?? r.provenance.observedAt).getTime()));
    const provenance =
      def.accumulatesObservations && earliest < winners[0].provenance.observedAt.getTime()
        ? { ...winners[0].provenance, firstObservedAt: new Date(earliest) }
        : winners[0].provenance;
    if (winners.length === 1) {
      out.push(provenance === winners[0].provenance ? winners[0] : { ...winners[0], provenance });
      continue;
    }
    merged += winners.length - 1;
    const data = def.mergeSameSource ? def.mergeSameSource(winners.map((w) => w.data)) : winners[0].data;
    out.push({ ...winners[0], data, provenance } as CanonicalRecord);
  }
  return { records: out, superseded, merged };
}
