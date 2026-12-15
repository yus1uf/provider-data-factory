import { toMinorUnits } from './money';
import { NORMALISERS } from './normalisers';

const n = NORMALISERS;

describe('normalisers', () => {
  describe('toInt (type drift: ids arrive as numbers in one export, strings in another)', () => {
    it.each([
      [1468, 1468],
      ['1468', 1468],
      [' 1468 ', 1468],
    ])('%p -> %p', (input, out) => expect(n.toInt.fn(input)).toBe(out));

    it.each([[1.5], ['14a'], [''], [{}]])('rejects %p', (input) => expect(() => n.toInt.fn(input)).toThrow());
  });

  describe('minutesRange (DeliveryTime: "25-40 mins", "30 mins")', () => {
    it.each([
      ['25-40 mins', { min: 25, max: 40 }],
      ['30 mins', { min: 30, max: 30 }],
      ['1 min', { min: 1, max: 1 }],
      ['1-2 hours', { min: 60, max: 120 }],
      ['25 - 40', { min: 25, max: 40 }],
    ])('%p', (input, out) => expect(n.minutesRange.fn(input)).toEqual(out));

    it('rejects inverted and unparseable ranges', () => {
      expect(() => n.minutesRange.fn('40-25 mins')).toThrow('inverted');
      expect(() => n.minutesRange.fn('soon')).toThrow('unrecognised');
    });
  });

  describe('toMinorUnits (prices are int|float|string; never store floats)', () => {
    it.each([
      [9, 'AED', 900],
      ['9', 'AED', 900],
      ['9.99', 'AED', 999],
      [12.5, 'AED', 1250],
      [0.1 + 0.2, 'AED', 30], // 0.30000000000000004 must not leak
      ['1.2345', 'KWD', 1235], // 3-decimal currency, half-up on the dropped digit
      [0, 'AED', 0], // free items exist (1,985 in the sample)
    ])('%p %s -> %p', (amount, currency, out) => expect(toMinorUnits(amount, currency)).toBe(out));

    it('rejects negatives, junk and unknown currencies', () => {
      expect(() => toMinorUnits(-1, 'AED')).toThrow();
      expect(() => toMinorUnits('abc', 'AED')).toThrow();
      expect(() => toMinorUnits(5, 'XXX')).toThrow('unsupported currency');
    });
  });

  it('nullIfMatches turns the "00000-00000" phone placeholder into null', () => {
    const placeholder = '^[0\\s+()-]*$';
    expect(n.nullIfMatches.fn('00000-00000', placeholder)).toBeNull();
    expect(n.nullIfMatches.fn('04-123-4567', placeholder)).toBe('04-123-4567');
  });

  describe('URL helpers (identity hides inside restaurant URLs)', () => {
    const url = 'https://www.talabat.com/uae/restaurant/648607/sla-restaurant-and-cafe-al-rowdah?aid=1468';
    it('extracts outlet code, slug, country and area', () => {
      expect(n.urlPathSegment.fn(url, 0)).toBe('uae');
      expect(n.urlPathSegment.fn(url, 2)).toBe('648607');
      expect(n.urlPathSegment.fn(url, 3)).toBe('sla-restaurant-and-cafe-al-rowdah');
      expect(n.urlQueryParam.fn(url, 'aid')).toBe('1468');
    });
    it('canonicalises by dropping the per-area query string (same outlet, different ?aid=)', () => {
      expect(n.urlStripQuery.fn(url)).toBe('https://www.talabat.com/uae/restaurant/648607/sla-restaurant-and-cafe-al-rowdah');
      expect(n.urlStripQuery.fn(url.replace('1468', '1461'))).toBe(n.urlStripQuery.fn(url));
    });
    it('fails loudly on a missing parameter', () => {
      expect(() => n.urlQueryParam.fn('https://x.test/a', 'aid')).toThrow('no "aid"');
    });
  });

  it.each([
    ['Karahi ', 'karahi'],
    ['Picks for you 🔥', 'picks-for-you'],
    ['RICE AND NOODLES', 'rice-and-noodles'],
    ['Crème Brûlée', 'creme-brulee'],
    ['Popular dishes-اطباق الشعبي', 'popular-dishes-اطباق-الشعبي'],
  ])('slugify %p -> %p (category keys; Arabic names must survive)', (input, out) =>
    expect(n.slugify.fn(input)).toBe(out),
  );

  it('slugify refuses names with nothing sluggable', () => expect(() => n.slugify.fn('🔥🔥')).toThrow());

  it('mapTo uses the fallback for unknown keys, throws without one', () => {
    expect(n.mapTo.fn('Offers', { Offers: 'offer' }, null)).toBe('offer');
    expect(n.mapTo.fn('Karahi', { Offers: 'offer' }, null)).toBeNull();
    expect(() => n.mapTo.fn('atlantis', { uae: 'AE' })).toThrow('unmapped');
  });
});
