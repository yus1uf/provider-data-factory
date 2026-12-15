import type { ZodType } from 'zod';
import {
  AreaSchema,
  CanonicalRecord,
  EntityDataMap,
  EntityKind,
  MenuItem,
  MenuItemSchema,
  RestaurantAreaSchema,
  RestaurantListingSchema,
  RestaurantProfileSchema,
} from './canonical';
import type { WriteOp } from '../ports/catalog-writer.port';

/** Target collection names. One collection per entity that owns a lifecycle. */
export const TARGET_COLLECTIONS = {
  areas: 'areas',
  restaurants: 'restaurants',
  restaurantAreas: 'restaurant_areas',
  menuItems: 'menu_items',
} as const;

export interface EntityDefinition<K extends EntityKind> {
  schema: ZodType<EntityDataMap[K]>;
  /** Natural key — stable across exports, used for dedupe and upserts. */
  naturalKey(data: EntityDataMap[K]): string;
  /**
   * Combine several records with the same key coming from the SAME source
   * document (e.g. an item listed in a real and a virtual category).
   * Must be associative and order-insensitive in its result.
   */
  mergeSameSource?(records: EntityDataMap[K][]): EntityDataMap[K];
  /**
   * True when every observation contributes to the stored state (commutative
   * $min/$max writes) rather than the latest one replacing the rest. Dedupe
   * then keeps the earliest observedAt in provenance.firstObservedAt, so the
   * result does not depend on how documents were split into batches.
   */
  accumulatesObservations?: boolean;
  /** Project onto a persistence-neutral write. Pure. */
  project(record: CanonicalRecord<K>): WriteOp;
}

const guardOf = (path: string, r: CanonicalRecord) => ({
  path,
  observedAt: r.provenance.observedAt,
  sourceId: r.provenance.sourceId,
});

const sourceStamp = (r: CanonicalRecord) => ({
  provider: r.provenance.provider,
  collection: r.provenance.sourceCollection,
  sourceId: r.provenance.sourceId,
  observedAt: r.provenance.observedAt,
});

/** Profile snapshot id: one menu document == one snapshot of that outlet's menu. */
export const snapshotIdOf = (r: CanonicalRecord) =>
  `${r.provenance.sourceCollection}/${r.provenance.sourceId}`;

function mergeMenuItems(records: MenuItem[]): MenuItem {
  // Prefer the occurrence under a real category (it carries the true
  // category key and position); virtual-category occurrences only add tags.
  const sorted = [...records].sort((a, b) => {
    if ((a.categoryKey === null) !== (b.categoryKey === null)) return a.categoryKey === null ? 1 : -1;
    return a.position - b.position;
  });
  const base = sorted[0];
  const tags = [...new Set(records.flatMap((r) => r.tags))].sort();
  return { ...base, tags };
}

export const ENTITY_DEFINITIONS: { [K in EntityKind]: EntityDefinition<K> } = {
  area: {
    schema: AreaSchema,
    naturalKey: (d) => `${d.platform}:${d.areaId}`,
    project: (r) => ({
      entity: 'area',
      collection: TARGET_COLLECTIONS.areas,
      key: { platform: r.data.platform, areaId: r.data.areaId },
      set: { name: r.data.name, slug: r.data.slug, source: sourceStamp(r) },
      guard: guardOf('source', r),
    }),
  },

  restaurantListing: {
    schema: RestaurantListingSchema,
    naturalKey: (d) => `${d.platform}:${d.outletCode}`,
    project: (r) => ({
      entity: 'restaurantListing',
      collection: TARGET_COLLECTIONS.restaurants,
      key: { platform: r.data.platform, outletCode: r.data.outletCode },
      // The listing owns its own sub-document. Top-level identity fields are
      // only seeded from it; the richer menu profile owns them. This makes the
      // final document independent of which source is processed first.
      set: {
        listing: { name: r.data.name, slug: r.data.slug, url: r.data.url },
        'sources.listing': sourceStamp(r),
      },
      setOnInsert: { name: r.data.name, slug: r.data.slug, url: r.data.url, hasProfile: false },
      guard: guardOf('sources.listing', r),
    }),
  },

  restaurantProfile: {
    schema: RestaurantProfileSchema,
    naturalKey: (d) => `${d.platform}:${d.outletCode}`,
    project: (r) => {
      const { platform, outletCode, ...profile } = r.data;
      return {
        entity: 'restaurantProfile',
        collection: TARGET_COLLECTIONS.restaurants,
        key: { platform, outletCode },
        set: { ...profile, hasProfile: true, 'sources.profile': sourceStamp(r) },
        guard: guardOf('sources.profile', r),
        snapshot: {
          role: 'parent',
          snapshotId: snapshotIdOf(r),
          children: { collection: TARGET_COLLECTIONS.menuItems, scope: { platform, outletCode } },
        },
      };
    },
  },

  restaurantArea: {
    schema: RestaurantAreaSchema,
    naturalKey: (d) => `${d.platform}:${d.outletCode}:${d.areaId}`,
    // An edge has no payload to conflict on: first/last seen are commutative.
    accumulatesObservations: true,
    project: (r) => ({
      entity: 'restaurantArea',
      collection: TARGET_COLLECTIONS.restaurantAreas,
      key: { platform: r.data.platform, outletCode: r.data.outletCode, areaId: r.data.areaId },
      set: {},
      min: { firstSeenAt: r.provenance.firstObservedAt ?? r.provenance.observedAt },
      max: { lastSeenAt: r.provenance.observedAt },
    }),
  },

  menuItem: {
    schema: MenuItemSchema,
    naturalKey: (d) => `${d.platform}:${d.outletCode}:${d.itemId}`,
    mergeSameSource: mergeMenuItems,
    project: (r) => {
      const { platform, outletCode, itemId, ...item } = r.data;
      return {
        entity: 'menuItem',
        collection: TARGET_COLLECTIONS.menuItems,
        key: { platform, outletCode, itemId },
        set: { ...item, active: true, snapshot: sourceStamp(r) },
        guard: guardOf('snapshot', r),
        snapshot: { role: 'child', snapshotId: snapshotIdOf(r) },
      };
    },
  },
};

export function entityDefinition<K extends EntityKind>(kind: K): EntityDefinition<K> {
  return ENTITY_DEFINITIONS[kind];
}
