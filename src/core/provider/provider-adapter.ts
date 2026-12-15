import type { ZodType } from 'zod';
import type { ExtractSpec, FieldMap, PathField } from '../mapping/mapping.types';

/**
 * THE SEAM. Everything provider-specific is expressed through this interface:
 * a boundary schema, a soft-error classifier, and declarative mappings onto
 * the canonical entities. The engine never imports a concrete provider.
 *
 * Onboarding a provider = implement one ProviderAdapter + register it.
 */

/** Outcome of inspecting a validated envelope before mapping it. */
export type Classification =
  | { action: 'process' }
  /** Provider told us there is nothing here (e.g. "not a restaurant page"). */
  | { action: 'skip'; reason: string }
  /** The envelope is well-formed but semantically unusable (e.g. HTTP 500). */
  | { action: 'reject'; reason: string };

export interface SourceSpec<Raw = any> {
  /** Logical name used in run options and counters, e.g. "menus". */
  name: string;
  /** Raw collection name in the staging database. */
  collection: string;
  /**
   * Boundary schema for one raw document. Validate the STRUCTURE the mapping
   * relies on; leave per-element field checks to the mapping so one bad
   * element does not quarantine its whole document.
   */
  envelope: ZodType<Raw>;
  classify?: (raw: Raw) => Classification;
  /** When the provider observed this document. Must come from the document. */
  observedAt: PathField;
  /** Per-document values shared by all extracts (currency, platform, ...). */
  context?: FieldMap;
  extracts: ExtractSpec[];
}

export interface ProviderAdapter {
  /** Stable provider id, stored as provenance, e.g. "xbyte". */
  id: string;
  description: string;
  sources: SourceSpec[];
}

export const PROVIDER_ADAPTERS = Symbol('PROVIDER_ADAPTERS');
