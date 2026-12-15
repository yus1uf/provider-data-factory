import type { SourceSpec } from '../../provider/provider-adapter';
import type { Rejection, SourceDocument } from '../pipeline.types';

export type ValidateOutcome = { ok: true; doc: SourceDocument } | { ok: false; rejection: Rejection };

const MAX_ISSUES = 10;

/**
 * Stage 1 — boundary validation. Checks the envelope against the provider's
 * schema, then lets the provider classify soft errors ("not a restaurant
 * page") as skips. Never throws for bad data.
 */
export function validate(doc: SourceDocument, source: SourceSpec): ValidateOutcome {
  const base = { sourceCollection: source.collection, sourceId: doc.sourceId, stage: 'validate' as const };
  const parsed = source.envelope.safeParse(doc.raw);
  if (!parsed.success) {
    return {
      ok: false,
      rejection: {
        ...base,
        kind: 'failed',
        reason: 'envelope schema violation',
        details: parsed.error.issues
          .slice(0, MAX_ISSUES)
          .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
      },
    };
  }
  const verdict = source.classify?.(parsed.data) ?? { action: 'process' as const };
  if (verdict.action === 'skip') return { ok: false, rejection: { ...base, kind: 'skipped', reason: verdict.reason } };
  if (verdict.action === 'reject') return { ok: false, rejection: { ...base, kind: 'failed', reason: verdict.reason } };
  // Keep the original document: the schema may strip keys the mapping still reads.
  return { ok: true, doc };
}
