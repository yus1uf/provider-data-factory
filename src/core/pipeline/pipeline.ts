import type { CanonicalRecord, EntityKind } from '../model/canonical';
import type { ProviderAdapter, SourceSpec } from '../provider/provider-adapter';
import type { ReasonCount, Rejection, SourceDocument, TransformCounters, TransformResult } from './pipeline.types';
import { deduplicate } from './stages/deduplicate';
import { mapDocument } from './stages/map';
import { normalise } from './stages/normalise';
import { project } from './stages/project';
import { validate } from './stages/validate';

/**
 * The pipeline: validate -> normalise -> map (per document) then
 * deduplicate -> project (per batch). Pure and deterministic: no I/O, no
 * clock, no randomness. Same documents in the same order => deep-equal result.
 */
export function transformBatch(provider: ProviderAdapter, source: SourceSpec, docs: SourceDocument[]): TransformResult {
  const rejections: Rejection[] = [];
  const mapped: CanonicalRecord[] = [];

  for (const doc of docs) {
    try {
      const validated = validate(doc, source);
      if (!validated.ok) {
        rejections.push(validated.rejection);
        continue;
      }
      const result = mapDocument(normalise(validated.doc), source, provider);
      mapped.push(...result.records);
      rejections.push(...result.rejections);
    } catch (e) {
      // A bug in a transform must not poison the batch: contain it to the document.
      rejections.push({
        kind: 'failed',
        stage: 'map',
        reason: 'transform crashed',
        sourceCollection: source.collection,
        sourceId: doc.sourceId,
        details: [(e as Error).message],
      });
    }
  }

  const deduped = deduplicate(mapped);
  const ops = project(deduped.records);

  const byEntity: Partial<Record<EntityKind, number>> = {};
  for (const r of deduped.records) byEntity[r.entity] = (byEntity[r.entity] ?? 0) + 1;

  const skippedReasons = countReasons(rejections.filter((r) => r.kind === 'skipped'));
  if (deduped.superseded > 0) {
    skippedReasons.push({ reason: 'duplicate: superseded by a newer observation', count: deduped.superseded });
  }
  const counters: TransformCounters = {
    read: docs.length,
    transformed: deduped.records.length,
    skipped: rejections.filter((r) => r.kind === 'skipped').length + deduped.superseded,
    failed: rejections.filter((r) => r.kind === 'failed').length,
    merged: deduped.merged,
    skippedReasons,
    failedReasons: countReasons(rejections.filter((r) => r.kind === 'failed')),
    byEntity,
  };
  return { records: deduped.records, ops, rejections, counters };
}

function countReasons(rejections: Rejection[]): ReasonCount[] {
  const counts = new Map<string, number>();
  for (const r of rejections) counts.set(r.reason, (counts.get(r.reason) ?? 0) + 1);
  return [...counts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => a.reason.localeCompare(b.reason));
}
