import { asSourceDocs, clone, loadRaw } from '../../../../test/support/fixtures';
import { xbyteAdapter } from '../../../providers/xbyte/xbyte.adapter';
import { validate } from './validate';

const source = (name: string) => xbyteAdapter.sources.find((s) => s.name === name)!;

describe('validate stage', () => {
  it('accepts a well-formed menu document and returns it untouched', () => {
    const [, good] = asSourceDocs(loadRaw('menus'));
    const out = validate(good, source('menus'));
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.doc).toBe(good);
  });

  it('classifies the provider "not a restaurant page" response as a skip, not a failure', () => {
    const [notARestaurant] = asSourceDocs(loadRaw('menus'));
    const out = validate(notARestaurant, source('menus'));
    expect(out).toEqual({
      ok: false,
      rejection: expect.objectContaining({
        kind: 'skipped',
        stage: 'validate',
        reason: 'provider: This is not restaurant page (Talabat).',
        sourceId: notARestaurant.sourceId,
      }),
    });
  });

  it('skips a listing page past the last page (no results, empty error)', () => {
    const docs = asSourceDocs(loadRaw('restaurants'));
    const errorPage = docs.find((d) => !(d.raw as any).payload.results)!;
    const out = validate(errorPage, source('restaurants'));
    expect(!out.ok && out.rejection.kind).toBe('skipped');
  });

  it('quarantines a structurally broken envelope with the offending path', () => {
    const raw = clone(loadRaw('locations')[0]);
    raw.payload.results = 'not-an-array';
    const out = validate({ sourceId: 'x1', raw }, source('locations'));
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.rejection).toMatchObject({ kind: 'failed', reason: 'envelope schema violation', sourceId: 'x1' });
      expect(out.rejection.details?.[0]).toMatch(/^payload\.results:/);
    }
  });

  it('rejects a non-200 provider response as failed', () => {
    const raw = clone(loadRaw('menus')[1]);
    raw.statusCode = 500;
    const out = validate({ sourceId: 'x2', raw }, source('menus'));
    expect(!out.ok && out.rejection).toMatchObject({ kind: 'failed', reason: 'provider HTTP status 500' });
  });
});
