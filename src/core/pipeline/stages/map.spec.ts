import { asSourceDocs, clone, loadRaw } from '../../../../test/support/fixtures';
import { xbyteAdapter } from '../../../providers/xbyte/xbyte.adapter';
import type { MenuItem, RestaurantProfile } from '../../model/canonical';
import { mapDocument } from './map';
import { normalise } from './normalise';

const source = (name: string) => xbyteAdapter.sources.find((s) => s.name === name)!;
const mapRaw = (name: string, raw: unknown, sourceId = 'doc-1') =>
  mapDocument(normalise({ sourceId, raw }), source(name), xbyteAdapter);

describe('map stage (xbyte mappings through the generic engine)', () => {
  const [, offersMenu, picksMenu] = loadRaw('menus');

  describe('menus', () => {
    it('produces one profile, one area edge, and one record per item occurrence', () => {
      const out = mapRaw('menus', offersMenu);
      expect(out.rejections).toEqual([]);
      const kinds = out.records.map((r) => r.entity);
      expect(kinds.filter((k) => k === 'restaurantProfile')).toHaveLength(1);
      expect(kinds.filter((k) => k === 'restaurantArea')).toHaveLength(1);
      const occurrences = offersMenu.payload.results[0].category.flatMap((c: any) => c.items).length;
      expect(kinds.filter((k) => k === 'menuItem')).toHaveLength(occurrences);
    });

    it('drops virtual categories from the category tree ("Offers", "Picks for you 🔥")', () => {
      for (const raw of [offersMenu, picksMenu]) {
        const profile = mapRaw('menus', raw).records.find((r) => r.entity === 'restaurantProfile')!.data as RestaurantProfile;
        const names = profile.categories.map((c) => c.name);
        expect(names).not.toContain('Offers');
        expect(names).not.toContain('Picks for you 🔥');
        expect(profile.categories.map((c) => c.position)).toEqual(names.map((_, i) => i));
      }
    });

    it('trims category names ("Karahi " -> "Karahi")', () => {
      const profile = mapRaw('menus', offersMenu).records.find((r) => r.entity === 'restaurantProfile')!
        .data as RestaurantProfile;
      expect(profile.categories.map((c) => c.name)).toContain('Karahi');
    });

    it('maps virtual-category occurrences to categoryKey=null + a tag (merged later by dedupe)', () => {
      const items = mapRaw('menus', picksMenu)
        .records.filter((r) => r.entity === 'menuItem')
        .map((r) => r.data as MenuItem);
      const virtual = items.filter((i) => i.categoryKey === null);
      expect(virtual.length).toBeGreaterThan(0);
      expect(virtual.every((i) => i.tags.join() === 'featured')).toBe(true);
      expect(items.filter((i) => i.categoryKey !== null).every((i) => i.tags.length === 0)).toBe(true);
    });

    it('decodes profile fields: GeoJSON [lng,lat] from strings, money in minor units, ETA range, placeholder phone', () => {
      const raw = clone(offersMenu);
      Object.assign(raw.payload.results[0], {
        latitude: '25.23018894217186',
        longitude: '55.31936521220774',
        deliveryFee: '9.99',
        DeliveryTime: '25-40 mins',
        'Minimum Order': 15,
        Contact: '00000-00000',
      });
      const profile = mapRaw('menus', raw).records.find((r) => r.entity === 'restaurantProfile')!.data as RestaurantProfile;
      expect(profile.location).toEqual({ type: 'Point', coordinates: [55.31936521220774, 25.23018894217186] });
      expect(profile.delivery).toEqual({
        fee: { amountMinor: 999, currency: 'AED' },
        minimumOrder: { amountMinor: 1500, currency: 'AED' },
        etaMinutes: { min: 25, max: 40 },
      });
      expect(profile.phone).toBeNull();
      expect(profile.country).toBe('AE');
      expect(profile.outletCode).toBe(Number(raw.payload.results[0].outletCode));
    });

    it('quarantines ONE bad item with its path and keeps its siblings', () => {
      const raw = clone(offersMenu);
      raw.payload.results[0].category[1].items[0].price = 'call us';
      const out = mapRaw('menus', raw);
      expect(out.rejections).toHaveLength(1);
      expect(out.rejections[0]).toMatchObject({
        kind: 'failed',
        stage: 'map',
        entity: 'menuItem',
        reason: 'menuItem: field mapping failed',
        sourcePath: 'payload.results[0].category[1].items[0]',
      });
      expect(out.rejections[0].details?.[0]).toMatch(/^price:/);
      const goodItems = out.records.filter((r) => r.entity === 'menuItem');
      const occurrences = raw.payload.results[0].category.flatMap((c: any) => c.items).length;
      expect(goodItems).toHaveLength(occurrences - 1);
    });

    it('refuses an outlet whose body outletCode disagrees with its URL id (unstable identity)', () => {
      const raw = clone(offersMenu);
      raw.payload.results[0].outletCode = 1;
      const out = mapRaw('menus', raw);
      expect(out.records.filter((r) => r.entity === 'restaurantProfile')).toHaveLength(0);
      expect(out.rejections[0].details?.[0]).toMatch(/outletCode: outletCode 1 disagrees with URL id/);
    });

    it('rejects out-of-range coordinates at the canonical boundary', () => {
      const raw = clone(offersMenu);
      raw.payload.results[0].latitude = '125.2';
      const out = mapRaw('menus', raw);
      expect(out.rejections.map((r) => r.reason)).toContain('restaurantProfile: field mapping failed');
    });

    it('treats item rating 0 as "unrated" (null) and keeps 1..5', () => {
      const raw = clone(offersMenu);
      raw.payload.results[0].category[1].items[0].rating = 0;
      raw.payload.results[0].category[1].items[1].rating = 4;
      const items = mapRaw('menus', raw)
        .records.filter((r) => r.entity === 'menuItem')
        .map((r) => r.data as MenuItem)
        .filter((i) => i.categoryKey !== null); // the virtual "Offers" rail repeats items with their original rating
      const [a, b] = raw.payload.results[0].category[1].items.map((i: any) => items.find((x) => x.itemId === i.item_id)!);
      expect(a.rating).toBeNull();
      expect(b.rating).toBe(4);
    });
  });

  describe('locations and listings (type drift and identity)', () => {
    it('accepts location_id as a string as well as a number', () => {
      const raw = clone(loadRaw('locations')[0]);
      raw.payload.results[0].location_id = String(raw.payload.results[0].location_id);
      const out = mapRaw('locations', raw);
      expect(out.rejections).toEqual([]);
      expect(typeof (out.records[0].data as any).areaId).toBe('number');
    });

    it('derives outletCode + canonical URL from the listing URL, and the area edge from params.areaId ("1468")', () => {
      const [zaab] = asSourceDocs(loadRaw('restaurants'));
      const out = mapDocument(normalise(zaab), source('restaurants'), xbyteAdapter);
      const listing = out.records.find((r) => r.entity === 'restaurantListing')!.data as any;
      expect(listing.url).not.toContain('?');
      expect(listing.url).toContain(`/${listing.outletCode}/`);
      const edges = out.records.filter((r) => r.entity === 'restaurantArea').map((r) => r.data as any);
      expect(edges.every((e) => e.areaId === 1468)).toBe(true);
    });

    it('stamps provenance with provider, source id, path and the document time (never "now")', () => {
      const raw = loadRaw('locations')[0];
      const out = mapRaw('locations', raw, 'src-42');
      expect(out.records[0].provenance).toEqual({
        provider: 'xbyte',
        sourceCollection: 'xbyte-raw-locations',
        sourceId: 'src-42',
        observedAt: raw.createdAt,
        sourcePath: 'payload.results[0]',
      });
    });
  });
});
