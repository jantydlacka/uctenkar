// Amounts are exact: parsed to bigint scaled by 10^4, stored as whole haléře.

const SCALE_DIGITS = 4;
const SCALE = 10n ** BigInt(SCALE_DIGITS);

// Optional sign, digits (or groups of three separated by a space), at most 4 decimals.
// More than 9 integer digits is not a receipt amount; the limit keeps `toHalere` inside safe integers.
const MAX_INTEGER_DIGITS = 9;
const DECIMAL = /^([+-]?)(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[.,](\d{1,4}))?$/;

/** Returns the amount times 10^4, or null unless the text is certainly a number. */
export const parseDecimal = (text: string): bigint | null => {
  const match = DECIMAL.exec(text.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ''] = match;
  const integerPart = whole.replace(/[ \u00a0]/g, '');
  if (integerPart.replace(/^0+(?=\d)/, '').length > MAX_INTEGER_DIGITS) return null;
  const value = BigInt(integerPart + fraction.padEnd(SCALE_DIGITS, '0'));
  return sign === '-' ? -value : value;
};

/** Rounds half away from zero. */
export const toHalere = (scaled: bigint): number => {
  const magnitude = scaled < 0n ? -scaled : scaled;
  const rounded = (magnitude + SCALE / 200n) / (SCALE / 100n);
  if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('Amount does not fit into whole haléře');
  }
  return Number(scaled < 0n ? -rounded : rounded);
};

/** Null when the text is null or not certainly a number. */
export const readHalere = (text: string | null): number | null => {
  const scaled = text === null ? null : parseDecimal(text);
  return scaled === null ? null : toHalere(scaled);
};

/** Two decimals, with a non-breaking space between thousands and a real minus sign. */
export const formatHalere = (halere: number): string => {
  const magnitude = Math.abs(halere);
  const crowns = Math.floor(magnitude / 100)
    .toString()
    .replace(/\B(?=(\d{3})+$)/g, '\u00a0');
  const cents = (magnitude % 100).toString().padStart(2, '0');
  return `${halere < 0 ? '\u2212' : ''}${crowns},${cents}`;
};

export const formatCzk = (halere: number): string => `${formatHalere(halere)}\u00a0Kč`;

/** Plain Czech decimal text of a scaled value; `digits` is the scale of `value`. */
export const formatScaled = (value: bigint, digits: number, minDecimals: number): string => {
  const sign = value < 0n ? '-' : '';
  const text = (value < 0n ? -value : value).toString().padStart(digits + 1, '0');
  const whole = text.slice(0, text.length - digits);
  let fraction = text.slice(text.length - digits);
  while (fraction.length > minDecimals && fraction.endsWith('0')) {
    fraction = fraction.slice(0, -1);
  }
  return `${sign}${whole}${fraction ? `,${fraction}` : ''}`;
};
