/** ISO 4217 minor-unit exponents for the currencies our platforms trade in. */
export const CURRENCY_EXPONENT: Readonly<Record<string, number>> = {
  AED: 2,
  SAR: 2,
  QAR: 2,
  EGP: 2,
  KWD: 3,
  BHD: 3,
  OMR: 3,
  JOD: 3,
  IQD: 3,
};

/**
 * Convert a decimal amount (number or numeric string) into integer minor units
 * without floating-point arithmetic: 12.35 AED -> 1235, 1.2345 KWD -> 1235
 * (round half up on the first dropped digit). Throws on anything non-numeric
 * or negative; prices are never negative.
 */
export function toMinorUnits(value: unknown, currency: string): number {
  const exponent = CURRENCY_EXPONENT[currency];
  if (exponent === undefined) throw new Error(`unsupported currency "${currency}"`);
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`amount is not finite: ${value}`);
    text = value.toFixed(Math.min(20, exponent + 1));
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    throw new Error(`amount must be a number or numeric string, got ${typeof value}`);
  }
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new Error(`amount is not a non-negative decimal: "${text}"`);
  const [, whole, frac = ''] = match;
  const kept = frac.padEnd(exponent, '0').slice(0, exponent);
  const roundUp = (frac[exponent] ?? '0') >= '5';
  const minor = Number(`${whole}${kept}`) + (roundUp ? 1 : 0);
  if (!Number.isSafeInteger(minor)) throw new Error(`amount out of range: "${text}"`);
  return minor;
}
