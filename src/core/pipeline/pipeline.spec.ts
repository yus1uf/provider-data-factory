import { asSourceDocs, clone, loadRaw } from '../../../test/support/fixtures';
import { xbyteAdapter } from '../../providers/xbyte/xbyte.adapter';
import { transformBatch } from './pipeline';

const source = (name: string) => xbyteAdapter.sources.find((s) => s.name === name)!;

describe('transformBatch (validate -> normalise -> map -> deduplicate -> project)', () => {
  it('is deterministic: same input, deep-equal output', () => {
    const docs = asSourceDocs(loadRaw('menus'));
    expect(transformBatch(xbyteAdapter, source('menus'), docs)).toEqual(
      transformBatch(xbyteAdapter, source('menus'), asSourceDocs(loadRaw('menus'))),
    );
  });

  it('accounts for every document: read = processed + skipped + failed docs', () => {
    const out = transformBatch(xbyteAdapter, source('menus'), asSourceDocs(loadRaw('menus')));
    expect(out.counters.read).toBe(3);
    expect(out.counters.skippedReasons).toEqual([{ reason: 'provider: This is not restaurant page (Talabat).', count: 1 }]);
    expect(out.counters.failed).toBe(0);
    expect(out.counters.byEntity.restaurantProfile).toBe(2);
    expect(out.counters.merged).toBeGreaterThan(0); // virtual-category duplicates folded
  });

  it('collapses the duplicate location snapshots and reports them as skipped duplicates', () => {
    const out = transformBatch(xbyteAdapter, source('locations'), asSourceDocs(loadRaw('locations')));
    expect(out.counters.byEntity.area).toBe(5);
    expect(out.counters.skippedReasons).toEqual([{ reason: 'duplicate: superseded by a newer observation', count: 5 }]);
  });

  it('contains a crashing transform to its document', () => {
    const docs = asSourceDocs(loadRaw('locations'));
    const poison = clone(docs[0]);
    poison.sourceId = 'poison';
    // a getter that throws simulates a bug inside the mapping of one document
    Object.defineProperty(poison.raw as object, 'domain', {
      get() {
        throw new Error('boom');
      },
      enumerable: true,
    });
    const out = transformBatch(xbyteAdapter, source('locations'), [poison, docs[1]]);
    expect(out.rejections).toEqual([expect.objectContaining({ sourceId: 'poison', kind: 'failed' })]);
    expect(out.counters.byEntity.area).toBe(5);
  });
});
