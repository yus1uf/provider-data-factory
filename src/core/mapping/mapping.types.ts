import type { EntityKind } from '../model/canonical';
import type { NormaliserName } from './normalisers';

/**
 * Declarative field mapping language. A provider describes WHERE values live
 * and HOW to coerce them; the engine (./engine.ts) does the walking. Paths are
 * rooted at a scope alias:
 *   "$.payload.results"      the source document
 *   "item.price"             an alias bound by an unwind or list step
 *   "$index.item"            0-based position of the current "item"
 *   "$ctx.currency"          a per-document context value
 * Segments may contain spaces ("restaurant.Minimum Order") and numeric
 * indexes ("$.payload.results[0]").
 */
export type Path = string;

/** A pipe argument may reference another value in scope. */
export interface Ref {
  $ref: Path;
}
export type PipeStep = NormaliserName | [NormaliserName, ...unknown[]];

export interface Predicate {
  path: Path;
  in?: readonly unknown[];
  notIn?: readonly unknown[];
}

interface FieldBase {
  /** Missing / null after the pipe is allowed and yields null. */
  optional?: boolean;
}
export interface PathField extends FieldBase {
  from: Path;
  pipe?: PipeStep[];
  /** Yield null (instead of the value) when the predicate holds. */
  nullWhen?: Predicate;
}
export interface ConstField {
  const: unknown;
}
/**
 * Escape hatch for values combining several inputs (e.g. a GeoJSON point).
 * Must be pure. Prefer the helpers in ./helpers.ts over ad-hoc functions.
 */
export interface ComputeField extends FieldBase {
  compute: (get: (path: Path) => unknown) => unknown;
}
export interface ListField {
  list: Path;
  as: string;
  where?: Predicate;
  fields: FieldMap;
}
/** A nested object whose fields are mapped from the same scope. */
export interface ObjectField {
  object: FieldMap;
}
export type FieldSpec = PathField | ConstField | ComputeField | ListField | ObjectField;
export type FieldMap = Record<string, FieldSpec>;

export interface UnwindStep {
  path: Path;
  as: string;
  where?: Predicate;
}

/** Explode a (possibly nested) array into one canonical record per element. */
export interface ExtractSpec {
  entity: EntityKind;
  unwind: UnwindStep[];
  fields: FieldMap;
}
