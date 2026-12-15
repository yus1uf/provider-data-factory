import { z } from 'zod';

/**
 * The canonical domain model. This is OUR contract, not the provider's:
 * every provider adapter maps onto these shapes, and the persistence layer
 * only ever sees these shapes. Adding a provider must not change this file.
 *
 * Identity rule: natural keys use the *platform's* identifiers (e.g. talabat's
 * outlet code), never the scraping provider's. Two providers scraping the same
 * platform therefore converge on the same entities. The provider is provenance.
 */

const platform = z.string().regex(/^[a-z0-9-]+$/, 'platform must be a lowercase slug');
const positiveId = z.number().int().positive();
const nonEmpty = z.string().min(1);
const httpUrl = z.string().url().refine((u) => /^https?:\/\//.test(u), 'must be http(s)');

export const MoneySchema = z
  .object({
    /** Integer amount in the currency's minor unit (fils, halalas, ...). No floats. */
    amountMinor: z.number().int().nonnegative(),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .strict();

export const AreaSchema = z
  .object({ platform, areaId: positiveId, name: nonEmpty, slug: nonEmpty })
  .strict();

/** What a listing page tells us about an outlet: just enough to know it exists. */
export const RestaurantListingSchema = z
  .object({ platform, outletCode: positiveId, name: nonEmpty, slug: nonEmpty, url: httpUrl })
  .strict();

/** Stable, URL-safe, Unicode-aware key derived from a display name. */
const slugKey = z.string().regex(/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u, 'must be a slug');

/**
 * Categories are keyed by their (slugified) NAME within an outlet. The
 * provider's category_id is not an identity: it is borrowed from one of the
 * category's own items (the last one in 3,890 of 3,896 cases), so it changes
 * whenever that item does. It is kept as a snapshot-local reference only.
 */
export const MenuCategorySchema = z
  .object({
    key: slugKey,
    name: nonEmpty,
    position: z.number().int().nonnegative(),
    providerCategoryId: positiveId,
  })
  .strict();

/** What a menu page tells us about an outlet: the full profile + category tree. */
export const RestaurantProfileSchema = z
  .object({
    platform,
    outletCode: positiveId,
    vendorId: positiveId,
    name: nonEmpty,
    slug: nonEmpty,
    url: httpUrl,
    logoUrl: httpUrl.nullable(),
    location: z
      .object({
        type: z.literal('Point'),
        coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
      })
      .strict()
      .nullable(),
    areaName: nonEmpty.nullable(),
    city: nonEmpty.nullable(),
    country: z.string().regex(/^[A-Z]{2}$/),
    phone: nonEmpty.nullable(),
    rating: z
      .object({
        average: z.number().min(0).max(5).nullable(),
        count: z.number().int().nonnegative(),
        reviewCount: z.number().int().nonnegative(),
      })
      .strict(),
    delivery: z
      .object({
        fee: MoneySchema.nullable(),
        minimumOrder: MoneySchema.nullable(),
        etaMinutes: z
          .object({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative() })
          .strict()
          .refine((r) => r.min <= r.max, 'eta min must be <= max')
          .nullable(),
      })
      .strict(),
    categories: z.array(MenuCategorySchema),
  })
  .strict();

/** Serviceability edge: outlet X is offered in area Y. Many-to-many. */
export const RestaurantAreaSchema = z
  .object({ platform, outletCode: positiveId, areaId: positiveId })
  .strict();

export const MenuItemSchema = z
  .object({
    platform,
    outletCode: positiveId,
    itemId: positiveId,
    /** Key of the owning category; null only if listed solely under a virtual category. */
    categoryKey: slugKey.nullable(),
    /** The provider's category id at this snapshot (see MenuCategorySchema). */
    providerCategoryId: positiveId.nullable(),
    name: nonEmpty,
    description: nonEmpty.nullable(),
    price: MoneySchema,
    imageUrl: httpUrl.nullable(),
    /** 1..5, null when unrated (provider sends 0). */
    rating: z.number().int().min(1).max(5).nullable(),
    /** Merchandising flags derived from virtual categories, e.g. "featured", "offer". Sorted. */
    tags: z.array(nonEmpty),
    position: z.number().int().nonnegative(),
  })
  .strict();

export type Money = z.infer<typeof MoneySchema>;
export type Area = z.infer<typeof AreaSchema>;
export type RestaurantListing = z.infer<typeof RestaurantListingSchema>;
export type RestaurantProfile = z.infer<typeof RestaurantProfileSchema>;
export type RestaurantArea = z.infer<typeof RestaurantAreaSchema>;
export type MenuItem = z.infer<typeof MenuItemSchema>;
export type MenuCategory = z.infer<typeof MenuCategorySchema>;

export interface EntityDataMap {
  area: Area;
  restaurantListing: RestaurantListing;
  restaurantProfile: RestaurantProfile;
  restaurantArea: RestaurantArea;
  menuItem: MenuItem;
}
export type EntityKind = keyof EntityDataMap;
export const ENTITY_KINDS: readonly EntityKind[] = [
  'area',
  'restaurantListing',
  'restaurantProfile',
  'restaurantArea',
  'menuItem',
];

/** Where a canonical record came from. Deterministic: no wall-clock values. */
export interface Provenance {
  provider: string;
  sourceCollection: string;
  sourceId: string;
  /** When the provider observed the data (from the source document, never "now"). */
  observedAt: Date;
  /**
   * Set by the deduplicate stage for entities that accumulate observations
   * (see EntityDefinition.accumulatesObservations): the earliest observedAt of
   * the records it collapsed into this one. Absent means "same as observedAt".
   */
  firstObservedAt?: Date;
  /** JSON path inside the source document, e.g. payload.results[0].category[2].items[5] */
  sourcePath: string;
}

export interface CanonicalRecord<K extends EntityKind = EntityKind> {
  entity: K;
  data: EntityDataMap[K];
  provenance: Provenance;
}
