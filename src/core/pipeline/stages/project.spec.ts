import { asSourceDocs, loadRaw } from '../../../../test/support/fixtures';
import { xbyteAdapter } from '../../../providers/xbyte/xbyte.adapter';
import { transformBatch } from '../pipeline';

const source = (name: string) => xbyteAdapter.sources.find((s) => s.name === name)!;

describe('project stage', () => {
  const menus = transformBatch(xbyteAdapter, source('menus'), asSourceDocs(loadRaw('menus')));
  const listings = transformBatch(xbyteAdapter, source('restaurants'), asSourceDocs(loadRaw('restaurants')));

  it('profile and listing target the same restaurant key but own different fields', () => {
    const profile = menus.ops.find((o) => o.entity === 'restaurantProfile')!;
    const listing = listings.ops.find((o) => o.entity === 'restaurantListing')!;
    expect(profile.collection).toBe('restaurants');
    expect(listing.collection).toBe('restaurants');
    expect(Object.keys(profile.key)).toEqual(['platform', 'outletCode']);
    // listing only SEEDS top-level identity; the profile owns it => order-independent result
    expect(listing.setOnInsert).toMatchObject({ name: expect.any(String), hasProfile: false });
    expect(listing.set).not.toHaveProperty('name');
    expect(profile.set).toHaveProperty('name');
    expect(profile.guard?.path).toBe('sources.profile');
    expect(listing.guard?.path).toBe('sources.listing');
  });

  it('menu items are children of the profile snapshot they came from', () => {
    for (const profile of menus.ops.filter((o) => o.entity === 'restaurantProfile')) {
      const snapshotId = profile.snapshot!.snapshotId;
      const children = menus.ops.filter((o) => o.snapshot?.role === 'child' && o.snapshot.snapshotId === snapshotId);
      expect(children.length).toBeGreaterThan(0);
      expect(children.every((c) => c.key.outletCode === profile.key.outletCode)).toBe(true);
    }
  });

  it('area edges carry only commutative first/last-seen bounds (no guard, no payload)', () => {
    const edge = listings.ops.find((o) => o.entity === 'restaurantArea')!;
    expect(edge.set).toEqual({});
    expect(edge.guard).toBeUndefined();
    expect(edge.min?.firstSeenAt).toBeInstanceOf(Date);
    expect(edge.max?.lastSeenAt).toBeInstanceOf(Date);
  });

  it('contains no wall-clock values: projecting twice is deep-equal', () => {
    const again = transformBatch(xbyteAdapter, source('menus'), asSourceDocs(loadRaw('menus')));
    expect(again.ops).toEqual(menus.ops);
  });
});
