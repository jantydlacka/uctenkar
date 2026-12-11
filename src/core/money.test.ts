import { formatCzk, parseDecimal, toHalere } from './money';

describe('parseDecimal', () => {
  it.each([
    ['12,90', 129000n],
    ['12.90', 129000n],
    ['0', 0n],
    ['007', 70000n],
    ['0.150', 1500n],
    ['187.90', 1879000n],
    ['999999999.9999', 9999999999999n],
    ['1 000 000', 10000000000n],
    ['1.2345', 12345n],
    ['-20,00', -200000n],
    ['+5', 50000n],
    [' 12,90 ', 129000n],
    ['1 234,50', 12345000n],
    ['1 234,50', 12345000n],
    ['12 345 678', 123456780000n],
  ])('parses %j exactly', (input, expected) => {
    expect(parseDecimal(input)).toBe(expected);
  });

  it.each([
    [''],
    ['   '],
    ['-'],
    ['abc'],
    ['1?,90'],
    ['12,'],
    [',5'],
    ['12,90,5'],
    ['1.234,50'],
    ['1,234.50'],
    ['1 2'],
    ['12 34'],
    ['1  234'],
    ['1 234 5'],
    ['--5'],
    ['5-'],
    ['1e3'],
    ['0x10'],
    ['1.23456'],
    ['12,90 Kč'],
    ['1234567890'],
    ['1 234 567 890,5'],
  ])('returns null for %j', (input) => {
    expect(parseDecimal(input)).toBeNull();
  });
});

describe('toHalere', () => {
  it.each([
    [129000n, 1290],
    [46975n * 10n, 4698],
    [46974n * 10n, 4697],
    [0n, 0],
    [49n, 0],
    [50n, 1],
    [-50n, -1],
    [-49n, 0],
    [-345000n, -3450],
  ])('rounds %s to %s halere, half away from zero', (scaled, expected) => {
    expect(toHalere(scaled)).toBe(expected);
  });

  it('never goes through a float', () => {
    expect(toHalere(parseDecimal('46.975') ?? 0n)).toBe(4698);
  });
});

describe('formatCzk', () => {
  it.each([
    [123450, '1\u00a0234,50\u00a0Kč'],
    [0, '0,00\u00a0Kč'],
    [5, '0,05\u00a0Kč'],
    [100, '1,00\u00a0Kč'],
    [100000000, '1\u00a0000\u00a0000,00\u00a0Kč'],
    [-123450, '\u22121\u00a0234,50\u00a0Kč'],
    [-5, '\u22120,05\u00a0Kč'],
  ])('formats %s as %j', (halere, expected) => {
    expect(formatCzk(halere)).toBe(expected);
  });
});
