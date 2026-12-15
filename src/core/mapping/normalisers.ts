/**
 * Pure, provider-agnostic value coercions used by mapping pipes.
 * Contract: (value, ...args) => value | throws Error(message).
 * Unless flagged `acceptsNull`, a normaliser is skipped for null/undefined
 * input so "optional" handling stays in one place (the engine).
 */
export interface Normaliser {
  fn: (value: unknown, ...args: any[]) => unknown;
  acceptsNull?: boolean;
}

const isIntString = (s: string) => /^-?\d+$/.test(s);
const isNumString = (s: string) => /^-?\d+(\.\d+)?$/.test(s);

function asUrl(value: unknown): URL {
  if (typeof value !== 'string') throw new Error(`expected URL string, got ${typeof value}`);
  try {
    return new URL(value);
  } catch {
    throw new Error(`invalid URL "${value}"`);
  }
}

export const NORMALISERS = {
  string: {
    fn: (v: unknown) => {
      if (typeof v === 'string') return v;
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      throw new Error(`expected string, got ${typeof v}`);
    },
  },
  /** Integer from number or integer-looking string ("1468" -> 1468). */
  toInt: {
    fn: (v: unknown) => {
      if (typeof v === 'number' && Number.isInteger(v)) return v;
      if (typeof v === 'string' && isIntString(v.trim())) return Number(v.trim());
      throw new Error(`expected integer, got ${JSON.stringify(v)}`);
    },
  },
  /** Finite number from number or decimal string ("25.23" -> 25.23). */
  toNumber: {
    fn: (v: unknown) => {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && isNumString(v.trim())) return Number(v.trim());
      throw new Error(`expected number, got ${JSON.stringify(v)}`);
    },
  },
  toDate: {
    fn: (v: unknown) => {
      const d = v instanceof Date ? v : typeof v === 'string' ? new Date(v) : null;
      if (!d || Number.isNaN(d.getTime())) throw new Error(`expected date, got ${JSON.stringify(v)}`);
      return d;
    },
  },
  lowercase: { fn: (v: unknown) => String(v).toLowerCase() },
  /**
   * Unicode-aware slug: "Karahi " -> "karahi", "Picks for you 🔥" -> "picks-for-you",
   * "Popular dishes-اطباق الشعبي" -> "popular-dishes-اطباق-الشعبي". Latin accents are folded.
   */
  slugify: {
    fn: (v: unknown) => {
      const slug = String(v)
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '');
      if (!slug) throw new Error(`cannot derive a slug from ${JSON.stringify(v)}`);
      return slug;
    },
  },
  /** null when value === sentinel (e.g. rating 0 means "unrated"). */
  nullIf: { fn: (v: unknown, sentinel: unknown) => (v === sentinel ? null : v) },
  /** null when the string matches a placeholder pattern (e.g. "00000-00000"). */
  nullIfMatches: {
    fn: (v: unknown, pattern: string) => (new RegExp(pattern).test(String(v)) ? null : v),
  },
  /** Lookup table. Unknown values throw unless a fallback is given. */
  mapTo: {
    acceptsNull: true,
    fn: (v: unknown, table: Record<string, unknown>, ...fallback: unknown[]) => {
      const key = String(v);
      if (v !== null && v !== undefined && Object.prototype.hasOwnProperty.call(table, key)) return table[key];
      if (fallback.length > 0) return fallback[0];
      throw new Error(`unmapped value ${JSON.stringify(v)}`);
    },
  },
  /** null -> [], x -> [x], arrays pass through. */
  toList: {
    acceptsNull: true,
    fn: (v: unknown) => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]),
  },
  url: {
    fn: (v: unknown) => {
      const u = asUrl(v);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`not an http(s) URL "${v}"`);
      return u.toString();
    },
  },
  /** Drop query string and fragment: stable canonical URL. */
  urlStripQuery: {
    fn: (v: unknown) => {
      const u = asUrl(v);
      u.search = '';
      u.hash = '';
      return u.toString();
    },
  },
  /** n-th non-empty path segment (0-based). */
  urlPathSegment: {
    fn: (v: unknown, index: number) => {
      const segment = asUrl(v).pathname.split('/').filter(Boolean)[index];
      if (segment === undefined) throw new Error(`URL has no path segment #${index}: "${v}"`);
      return decodeURIComponent(segment);
    },
  },
  urlQueryParam: {
    fn: (v: unknown, name: string) => {
      const value = asUrl(v).searchParams.get(name);
      if (value === null || value === '') throw new Error(`URL has no "${name}" parameter: "${v}"`);
      return value;
    },
  },
  /**
   * Human duration ranges -> minutes: "25-40 mins" -> {min:25,max:40},
   * "30 mins" -> {min:30,max:30}, "1-2 hours" -> {min:60,max:120}.
   */
  minutesRange: {
    fn: (v: unknown) => {
      const m = /^(\d+)\s*(?:-|–|to)?\s*(\d+)?\s*(m|min|mins|minutes|h|hr|hrs|hour|hours)?$/i.exec(String(v).trim());
      if (!m) throw new Error(`unrecognised duration "${v}"`);
      const factor = m[3] && /^h/i.test(m[3]) ? 60 : 1;
      const min = Number(m[1]) * factor;
      const max = Number(m[2] ?? m[1]) * factor;
      if (min > max) throw new Error(`duration range inverted "${v}"`);
      return { min, max };
    },
  },
} satisfies Record<string, Normaliser>;

export type NormaliserName = keyof typeof NORMALISERS;
