import type { ComputeField, Path } from './mapping.types';
import { toMinorUnits } from './money';
import { NORMALISERS } from './normalisers';

/**
 * Reusable field builders for values that combine several inputs. They keep
 * provider mappings declarative ("money from X in currency Y") while the
 * logic lives here, once, under test.
 */

const isNil = (v: unknown) => v === null || v === undefined || v === '';

/** GeoJSON Point from separate lat/lng fields (numbers or numeric strings). */
export function geoPoint(latPath: Path, lngPath: Path): ComputeField {
  return {
    optional: true,
    compute: (get) => {
      const lat = get(latPath);
      const lng = get(lngPath);
      if (isNil(lat) || isNil(lng)) return null;
      const la = NORMALISERS.toNumber.fn(lat) as number;
      const ln = NORMALISERS.toNumber.fn(lng) as number;
      if (Math.abs(la) > 90 || Math.abs(ln) > 180) throw new Error(`coordinates out of range (${la}, ${ln})`);
      if (la === 0 && ln === 0) return null; // "null island": a placeholder, not a place
      return { type: 'Point', coordinates: [ln, la] };
    },
  };
}

/** Money in integer minor units; currency resolved from another path. */
export function money(amountPath: Path, currencyPath: Path, opts: { optional?: boolean } = {}): ComputeField {
  return {
    optional: opts.optional,
    compute: (get) => {
      const amount = get(amountPath);
      if (isNil(amount)) return null;
      const currency = get(currencyPath);
      if (typeof currency !== 'string') throw new Error(`currency unresolved at ${currencyPath}`);
      return { amountMinor: toMinorUnits(amount, currency), currency };
    },
  };
}
