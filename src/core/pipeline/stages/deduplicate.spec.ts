import type { CanonicalRecord, MenuItem } from '../../model/canonical';
import { deduplicate } from './deduplicate';
import { project as projectOps } from './project';

const at = (iso: string) => new Date(iso);
const area = (areaId: number, name: string, sourceId: string, observedAt: string): CanonicalRecord => ({
  entity: 'area',
  data: { platform: 'talabat', areaId, name, slug: name.toLowerCase() },
  provenance: { provider: 'p', sourceCollection: 'c', sourceId, observedAt: at(observedAt), sourcePath: '' },
});
const item = (over: Partial<MenuItem>, sourceId = 's1'): CanonicalRecord => ({
  entity: 'menuItem',
  data: {
    platform: 'talabat',
    outletCode: 1,
    itemId: 10,
    categoryKey: 'noodles',
    providerCategoryId: 100,
    name: 'Pad Thai',
    description: null,
    price: { amountMinor: 5700, currency: 'AED' },
    imageUrl: null,
    rating: null,
    tags: [],
    position: 4,
    ...over,
  },
  provenance: { provider: 'p', sourceCollection: 'c', sourceId, observedAt: at('2026-09-14T00:00:00Z'), sourcePath: '' },
});

describe('deduplicate stage', () => {
  it('collapses repeated snapshots (the 8 identical location exports) to the latest observation', () => {
    const records = [
      area(1280, 'Old', 'a', '2026-09-14T04:59:25Z'),
      area(1280, 'Newest', 'c', '2026-09-14T05:05:57Z'),
      area(1280, 'Middle', 'b', '2026-09-14T05:00:00Z'),
    ];
    const out = deduplicate(records);
    expect(out.records.map((r) => (r.data as any).name)).toEqual(['Newest']);
    expect(out.superseded).toBe(2);
  });

  it('breaks observedAt ties by sourceId so the winner never depends on input order', () => {
    const a = area(1, 'from-a', 'aaa', '2026-09-14T05:00:00Z');
    const b = area(1, 'from-b', 'bbb', '2026-09-14T05:00:00Z');
    expect(deduplicate([a, b]).records[0].data).toEqual(deduplicate([b, a]).records[0].data);
    expect((deduplicate([a, b]).records[0].data as any).name).toBe('from-b');
  });

  it('merges an item listed under a real AND a virtual category: real category wins, tags are unioned', () => {
    const virtualFirst = item({ categoryKey: null, providerCategoryId: null, tags: ['featured'], position: 0 });
    const real = item({ categoryKey: 'noodles', providerCategoryId: 100, tags: [], position: 4 });
    const offer = item({ categoryKey: null, providerCategoryId: null, tags: ['offer'], position: 2 });
    for (const order of [
      [virtualFirst, real, offer],
      [real, offer, virtualFirst],
    ]) {
      const out = deduplicate(order);
      expect(out.records).toHaveLength(1);
      expect(out.merged).toBe(2);
      expect(out.records[0].data).toMatchObject({ categoryKey: 'noodles', providerCategoryId: 100, position: 4, tags: ['featured', 'offer'] });
    }
  });

  it('keeps the earliest sighting of an edge, so firstSeenAt does not depend on batch boundaries', () => {
    // The same outlet listed in the same area by three re-fetched listing pages.
    const edge = (sourceId: string, observedAt: string): CanonicalRecord => ({
      entity: 'restaurantArea',
      data: { platform: 'talabat', outletCode: 673994, areaId: 1468 },
      provenance: { provider: 'p', sourceCollection: 'c', sourceId, observedAt: at(observedAt), sourcePath: '' },
    });
    const pages = [edge('b', '2026-09-14T05:08:59Z'), edge('a', '2026-09-14T05:00:31Z'), edge('c', '2026-09-14T05:09:20Z')];
    const project = (rs: CanonicalRecord[]) => projectOps(deduplicate(rs).records);

    // one batch holding all three pages ...
    const [together] = project(pages);
    expect(together.min).toEqual({ firstSeenAt: at('2026-09-14T05:00:31Z') });
    expect(together.max).toEqual({ lastSeenAt: at('2026-09-14T05:09:20Z') });
    // ... gives the same bounds as one batch per page, whatever the order
    const separate = [...pages].reverse().flatMap((p) => project([p]));
    const firstSeen = Math.min(...separate.map((o) => o.min!.firstSeenAt.getTime()));
    const lastSeen = Math.max(...separate.map((o) => o.max!.lastSeenAt.getTime()));
    expect([firstSeen, lastSeen]).toEqual([together.min!.firstSeenAt.getTime(), together.max!.lastSeenAt.getTime()]);
  });

  it('does not add firstObservedAt to latest-wins entities', () => {
    const out = deduplicate([area(1, 'old', 'a', '2026-09-14T04:00:00Z'), area(1, 'new', 'b', '2026-09-14T05:00:00Z')]);
    expect(out.records[0].provenance.firstObservedAt).toBeUndefined();
  });

  it('keeps distinct keys apart and preserves first-occurrence order', () => {
    const out = deduplicate([area(2, 'two', 'a', '2026-01-01'), area(1, 'one', 'a', '2026-01-01')]);
    expect(out.records.map((r) => (r.data as any).areaId)).toEqual([2, 1]);
    expect(out.superseded + out.merged).toBe(0);
  });
});
