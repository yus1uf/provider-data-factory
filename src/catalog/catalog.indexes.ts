import type { IndexDescription } from 'mongodb';
import { TARGET_COLLECTIONS } from '../core/model/entities';

/**
 * Every index exists for a named query or invariant. Unique indexes on
 * natural keys are not optional: the idempotent upserts and the stale-write
 * guard rely on them (a guarded upsert that loses becomes a duplicate-key
 * error instead of a second document).
 */
export const CATALOG_INDEXES: Record<string, IndexDescription[]> = {
  [TARGET_COLLECTIONS.areas]: [
    // identity / upsert key
    { key: { platform: 1, areaId: 1 }, name: 'uniq_platform_area', unique: true },
    // lookup by slug. NOT unique: the platform reuses slugs across cities ("al-soor", "industrial-area").
    { key: { platform: 1, slug: 1 }, name: 'platform_slug' },
  ],
  [TARGET_COLLECTIONS.restaurants]: [
    { key: { platform: 1, outletCode: 1 }, name: 'uniq_platform_outlet', unique: true },
    // the menu payload's own id; useful to join other exports keyed on it
    { key: { platform: 1, vendorId: 1 }, name: 'platform_vendor', sparse: true },
    // "restaurants near me"
    { key: { location: '2dsphere' }, name: 'geo_location', sparse: true },
  ],
  [TARGET_COLLECTIONS.restaurantAreas]: [
    // identity + "which areas does outlet X serve"
    { key: { platform: 1, outletCode: 1, areaId: 1 }, name: 'uniq_outlet_area', unique: true },
    // "which outlets serve area Y" (the main consumer query)
    { key: { platform: 1, areaId: 1, outletCode: 1 }, name: 'area_outlets' },
  ],
  [TARGET_COLLECTIONS.menuItems]: [
    { key: { platform: 1, outletCode: 1, itemId: 1 }, name: 'uniq_outlet_item', unique: true },
    // render an outlet's live menu in order; also serves the snapshot sweep (prefix)
    { key: { platform: 1, outletCode: 1, active: 1, categoryKey: 1, position: 1 }, name: 'outlet_menu' },
  ],
};

export const LEDGER_COLLECTIONS = {
  runs: 'factory_runs',
  batches: 'factory_batches',
  quarantine: 'factory_quarantine',
} as const;

export const LEDGER_INDEXES: Record<string, IndexDescription[]> = {
  [LEDGER_COLLECTIONS.runs]: [{ key: { createdAt: -1 }, name: 'recent_runs' }],
  [LEDGER_COLLECTIONS.batches]: [
    // finalizer: "how many batches of run R are terminal"; summary streaming
    { key: { runId: 1, status: 1 }, name: 'run_status' },
  ],
  [LEDGER_COLLECTIONS.quarantine]: [
    // GET /runs/:id/errors, paginated, optionally filtered by kind
    { key: { runId: 1, kind: 1, sourceCollection: 1, sourceId: 1, _id: 1 }, name: 'run_errors' },
  ],
};
