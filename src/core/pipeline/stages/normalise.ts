import type { SourceDocument } from '../pipeline.types';

/**
 * Stage 2 — structural normalisation, provider-agnostic:
 *  - strings: Unicode NFC, CR/LF/tabs and runs of whitespace collapsed to one
 *    space, trimmed; an empty string becomes null ("" and missing mean the same).
 *  - plain objects/arrays are copied recursively; everything else (numbers,
 *    Dates, ObjectIds, ...) passes through untouched.
 * Returns a new document: the input is never mutated.
 */
export function normaliseValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const s = value.normalize('NFC').replace(/\s+/g, ' ').trim();
    return s === '' ? null : s;
  }
  if (Array.isArray(value)) return value.map(normaliseValue);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = normaliseValue(v);
    return out;
  }
  return value;
}

export function normalise(doc: SourceDocument): SourceDocument {
  return { sourceId: doc.sourceId, raw: normaliseValue(doc.raw) };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}
