import { evaluateFields, rootScope, runExtract } from '../../mapping/engine';
import type { CanonicalRecord } from '../../model/canonical';
import { entityDefinition } from '../../model/entities';
import type { ProviderAdapter, SourceSpec } from '../../provider/provider-adapter';
import type { Rejection, SourceDocument } from '../pipeline.types';

export interface MapOutcome {
  records: CanonicalRecord[];
  rejections: Rejection[];
}

/**
 * Stage 3 — map one normalised document onto canonical records using the
 * provider's declarative extracts, then validate each record against the
 * canonical schema (the second boundary). A bad element quarantines only
 * itself; its siblings continue.
 */
export function mapDocument(doc: SourceDocument, source: SourceSpec, provider: ProviderAdapter): MapOutcome {
  const base = { sourceCollection: source.collection, sourceId: doc.sourceId, stage: 'map' as const };
  const head = evaluateFields({ ...(source.context ?? {}), __observedAt: source.observedAt }, rootScope(doc.raw));
  if (head.issues.length) {
    return {
      records: [],
      rejections: [{ ...base, kind: 'failed', reason: 'document context mapping failed', details: head.issues }],
    };
  }
  const { __observedAt, ...context } = head.value;
  const observedAt = __observedAt as Date;
  const scope = rootScope(doc.raw, context);

  const records: CanonicalRecord[] = [];
  const rejections: Rejection[] = [];
  for (const extract of source.extracts) {
    const { fragments, failures } = runExtract(scope, extract);
    for (const f of failures) {
      rejections.push({
        ...base,
        kind: 'failed',
        entity: f.entity,
        sourcePath: f.sourcePath,
        reason: `${f.entity}: field mapping failed`,
        details: f.issues,
      });
    }
    for (const fragment of fragments) {
      const parsed = entityDefinition(fragment.entity).schema.safeParse(fragment.data);
      if (!parsed.success) {
        rejections.push({
          ...base,
          kind: 'failed',
          entity: fragment.entity,
          sourcePath: fragment.sourcePath,
          reason: `${fragment.entity}: canonical schema violation`,
          details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        });
        continue;
      }
      records.push({
        entity: fragment.entity,
        data: parsed.data,
        provenance: {
          provider: provider.id,
          sourceCollection: source.collection,
          sourceId: doc.sourceId,
          observedAt,
          sourcePath: fragment.sourcePath,
        },
      } as CanonicalRecord);
    }
  }
  return { records, rejections };
}
