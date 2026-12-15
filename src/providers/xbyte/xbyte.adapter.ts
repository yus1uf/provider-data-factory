import { geoPoint, money } from '../../core/mapping/helpers';
import type { ComputeField, FieldMap, PathField } from '../../core/mapping/mapping.types';
import { NORMALISERS } from '../../core/mapping/normalisers';
import type { Classification, ProviderAdapter, SourceSpec } from '../../core/provider/provider-adapter';
import {
  LocationsEnvelope,
  LocationsRaw,
  MenusEnvelope,
  MenusRaw,
  RestaurantsEnvelope,
  RestaurantsRaw,
} from './xbyte.envelopes';

/**
 * xbyte — scrapes the talabat platform. Everything this provider does
 * differently lives in this file: collection names, where values hide, how
 * they are encoded, and which provider responses mean "nothing here".
 */

/** talabat URL country slug -> ISO country / currency. */
const COUNTRY_BY_SLUG = {
  uae: 'AE', kuwait: 'KW', ksa: 'SA', bahrain: 'BH', oman: 'OM', qatar: 'QA', jordan: 'JO', egypt: 'EG', iraq: 'IQ',
};
const CURRENCY_BY_SLUG = {
  uae: 'AED', kuwait: 'KWD', ksa: 'SAR', bahrain: 'BHD', oman: 'OMR', qatar: 'QAR', jordan: 'JOD', egypt: 'EGP', iraq: 'IQD',
};

/**
 * talabat injects merchandising rails into the category list. They are not
 * categories: their category_id is borrowed from one of their own items (so it
 * collides with real ids) and every item they list also appears under a real
 * category. We drop them as categories and keep the signal as an item tag.
 */
const VIRTUAL_CATEGORY_TAGS: Record<string, string> = {
  'Picks for you 🔥': 'featured',
  Offers: 'offer',
};
const VIRTUAL_CATEGORY_NAMES = Object.keys(VIRTUAL_CATEGORY_TAGS);

/** "00000-00000" and friends: the provider's "no phone" placeholder. */
const PLACEHOLDER_PHONE = '^[0\\s+()-]*$';

const platform: PathField = { from: '$.domain', pipe: ['lowercase'] };
const observedAt: PathField = { from: '$.createdAt', pipe: ['toDate'] };
const fromCtx = (name: string): PathField => ({ from: `$ctx.${name}` });

/** talabat restaurant URL: /<country>/restaurant/<outletCode>/<slug>?aid=<areaId> */
const outletCodeFromUrl = (url: unknown) =>
  NORMALISERS.toInt.fn(NORMALISERS.urlPathSegment.fn(url, 2)) as number;

/**
 * The outlet code is the identity shared by listing and menu documents.
 * Listings only carry it inside the URL; menus carry it twice (URL and
 * `outletCode`). Use the URL in both so keys derive identically, and refuse
 * documents where the two disagree rather than guessing.
 */
const menuOutletCode: ComputeField = {
  compute: (get) => {
    const fromUrl = outletCodeFromUrl(get('$.params.restaurant_url'));
    const fromBody = get('r.outletCode');
    if (fromBody !== null && fromBody !== undefined && Number(fromBody) !== fromUrl) {
      throw new Error(`outletCode ${String(fromBody)} disagrees with URL id ${fromUrl}`);
    }
    return fromUrl;
  },
};

const locations: SourceSpec<LocationsRaw> = {
  name: 'locations',
  collection: 'xbyte-raw-locations',
  envelope: LocationsEnvelope,
  classify: (raw): Classification =>
    raw.statusCode !== 200 ? { action: 'reject', reason: `provider HTTP status ${raw.statusCode}` } : { action: 'process' },
  observedAt,
  context: { platform },
  extracts: [
    {
      entity: 'area',
      unwind: [{ path: '$.payload.results', as: 'loc' }],
      fields: {
        platform: fromCtx('platform'),
        areaId: { from: 'loc.location_id', pipe: ['toInt'] },
        name: { from: 'loc.location_name', pipe: ['string'] },
        slug: { from: 'loc.location_slug', pipe: ['string', 'lowercase'] },
      },
    },
  ],
};

const listingOutletCode: PathField = { from: 'r.restaurant_url', pipe: [['urlPathSegment', 2], 'toInt'] };

const restaurants: SourceSpec<RestaurantsRaw> = {
  name: 'restaurants',
  collection: 'xbyte-raw-restaurants',
  envelope: RestaurantsEnvelope,
  classify: (raw): Classification => {
    if (raw.statusCode !== 200) return { action: 'reject', reason: `provider HTTP status ${raw.statusCode}` };
    if (!raw.payload.results?.length) return { action: 'skip', reason: 'provider: listing page has no results' };
    return { action: 'process' };
  },
  observedAt,
  context: { platform },
  extracts: [
    {
      entity: 'restaurantListing',
      unwind: [{ path: '$.payload.results', as: 'r' }],
      fields: {
        platform: fromCtx('platform'),
        outletCode: listingOutletCode,
        name: { from: 'r.restaurant_name', pipe: ['string'] },
        slug: { from: 'r.restaurant_url', pipe: [['urlPathSegment', 3]] },
        url: { from: 'r.restaurant_url', pipe: ['urlStripQuery'] },
      },
    },
    {
      // The listing was requested for one area: every outlet on it serves that area.
      entity: 'restaurantArea',
      unwind: [{ path: '$.payload.results', as: 'r' }],
      fields: {
        platform: fromCtx('platform'),
        outletCode: listingOutletCode,
        areaId: { from: '$.params.areaId', pipe: ['toInt'] },
      },
    },
  ],
};

const profileFields: FieldMap = {
  platform: fromCtx('platform'),
  outletCode: menuOutletCode,
  vendorId: { from: 'r.id', pipe: ['toInt'] },
  name: { from: 'r.name', pipe: ['string'] },
  slug: { from: '$.params.restaurant_url', pipe: [['urlPathSegment', 3]] },
  url: { from: '$.params.restaurant_url', pipe: ['urlStripQuery'] },
  logoUrl: { from: 'r.logo', pipe: ['url'], optional: true },
  location: geoPoint('r.latitude', 'r.longitude'),
  // Despite its name, "Restaurant Address" holds an area name ("Oud Metha").
  areaName: { from: 'r.Restaurant Address', pipe: ['string'], optional: true },
  city: { from: 'r.City', pipe: ['string'], optional: true },
  country: fromCtx('country'),
  phone: { from: 'r.Contact', pipe: ['string', ['nullIfMatches', PLACEHOLDER_PHONE]], optional: true },
  rating: {
    object: {
      average: { from: 'r.rate', pipe: ['toNumber'], optional: true },
      count: { from: 'r.totalRatings', pipe: ['toInt'] },
      reviewCount: { from: 'r.totalReviews', pipe: ['toInt'] },
    },
  },
  delivery: {
    object: {
      fee: money('r.deliveryFee', '$ctx.currency', { optional: true }),
      minimumOrder: money('r.Minimum Order', '$ctx.currency', { optional: true }),
      etaMinutes: { from: 'r.DeliveryTime', pipe: ['minutesRange'], optional: true },
    },
  },
  categories: {
    list: 'r.category',
    as: 'c',
    where: { path: 'c.category_name', notIn: VIRTUAL_CATEGORY_NAMES },
    fields: {
      key: { from: 'c.category_name', pipe: ['string', 'slugify'] },
      name: { from: 'c.category_name', pipe: ['string'] },
      position: { from: '$index.c' },
      providerCategoryId: { from: 'c.category_id', pipe: ['toInt'] },
    },
  },
};

const menus: SourceSpec<MenusRaw> = {
  name: 'menus',
  collection: 'xbyte-raw-menus',
  envelope: MenusEnvelope,
  classify: (raw): Classification => {
    if (raw.statusCode !== 200) return { action: 'reject', reason: `provider HTTP status ${raw.statusCode}` };
    if (raw.payload.Message && !raw.payload.results?.length) {
      return { action: 'skip', reason: `provider: ${raw.payload.Message}` };
    }
    if (!raw.payload.results?.length) return { action: 'skip', reason: 'provider: empty menu payload' };
    return { action: 'process' };
  },
  observedAt,
  context: {
    platform,
    country: { from: '$.params.restaurant_url', pipe: [['urlPathSegment', 0], ['mapTo', COUNTRY_BY_SLUG]] },
    currency: { from: '$.params.restaurant_url', pipe: [['urlPathSegment', 0], ['mapTo', CURRENCY_BY_SLUG]] },
  },
  extracts: [
    {
      entity: 'restaurantProfile',
      unwind: [{ path: '$.payload.results', as: 'r' }],
      fields: profileFields,
    },
    {
      entity: 'menuItem',
      unwind: [
        { path: '$.payload.results', as: 'r' },
        { path: 'r.category', as: 'c' },
        { path: 'c.items', as: 'i' },
      ],
      fields: {
        platform: fromCtx('platform'),
        outletCode: menuOutletCode,
        itemId: { from: 'i.item_id', pipe: ['toInt'] },
        categoryKey: {
          from: 'c.category_name',
          pipe: ['string', 'slugify'],
          nullWhen: { path: 'c.category_name', in: VIRTUAL_CATEGORY_NAMES },
          optional: true,
        },
        providerCategoryId: {
          from: 'c.category_id',
          pipe: ['toInt'],
          nullWhen: { path: 'c.category_name', in: VIRTUAL_CATEGORY_NAMES },
          optional: true,
        },
        name: { from: 'i.item_name', pipe: ['string'] },
        description: { from: 'i.description', pipe: ['string'], optional: true },
        price: money('i.price', '$ctx.currency'),
        imageUrl: { from: 'i.image', pipe: ['url'], optional: true },
        rating: { from: 'i.rating', pipe: ['toInt', ['nullIf', 0]], optional: true },
        tags: { from: 'c.category_name', pipe: [['mapTo', VIRTUAL_CATEGORY_TAGS, null], 'toList'] },
        position: { from: '$index.i' },
      },
    },
    {
      // Menu URLs are area-scoped (?aid=): the outlet was offered in that area.
      entity: 'restaurantArea',
      unwind: [{ path: '$.payload.results', as: 'r' }],
      fields: {
        platform: fromCtx('platform'),
        outletCode: menuOutletCode,
        areaId: { from: '$.params.restaurant_url', pipe: [['urlQueryParam', 'aid'], 'toInt'] },
      },
    },
  ],
};

export const xbyteAdapter: ProviderAdapter = {
  id: 'xbyte',
  description: 'xbyte scraper exports of the talabat platform (locations, area listings, menus)',
  sources: [locations, restaurants, menus],
};
