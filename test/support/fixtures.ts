import { readFileSync } from 'fs';
import { join } from 'path';
import { BSON } from 'mongodb';
import type { SourceDocument } from '../../src/core/pipeline/pipeline.types';

export const FIXTURE_DIR = join(__dirname, '..', 'fixtures');

/** Raw documents exactly as the Mongo driver would return them (ObjectId, Date, plain numbers). */
export function loadRaw(name: 'locations' | 'restaurants' | 'menus'): any[] {
  const text = readFileSync(join(FIXTURE_DIR, `compero-xbyte.xbyte-raw-${name}.json`), 'utf8');
  return BSON.EJSON.parse(text, { relaxed: true }) as any[];
}

export function asSourceDocs(raws: any[]): SourceDocument[] {
  return raws.map((raw) => ({ sourceId: String(raw._id), raw }));
}

/** Deep clone that keeps Date/ObjectId types in Jest's realm (structuredClone does not). */
export const clone = <T>(v: T): T =>
  BSON.EJSON.parse(BSON.EJSON.stringify(v as any, { relaxed: false }), { relaxed: true }) as T;
