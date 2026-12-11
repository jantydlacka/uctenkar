import { afterFailure, isCounted, statusOf } from './status';
import { makeItem, makeReceipt, TODAY } from './testReceipt';
import { validate } from './validate';

describe('statusOf', () => {
  const statusFor = (t = makeReceipt()) => statusOf(t, validate(t, TODAY));

  it('is done without findings', () => expect(statusFor()).toBe('done'));

  it('is review with an error finding', () => {
    expect(statusFor(makeReceipt({ celkem: '99.00' }))).toBe('review');
  });

  it('is review with an unknown category', () => {
    expect(statusFor(makeReceipt({ polozky: [makeItem({ kategorie_neznama: 'elektro' })] }))).toBe('review');
  });

  it('is done with a warning only', () => {
    const t = makeReceipt({ polozky: [makeItem({ ean: '8590000000009' })] });
    expect(validate(t, TODAY).findings.map((f) => f.severity)).toEqual(['warning']);
    expect(statusFor(t)).toBe('done');
  });

  it.each([
    ['no items', makeReceipt({ polozky: [] })],
    ['a zero total', makeReceipt({ celkem: '0.00' })],
  ])('is review with %s', (_name, t) => expect(statusFor(t)).toBe('review'));

  it('skipped checks do not matter', () => {
    const t = makeReceipt({ platby: [] });
    expect(validate(t, TODAY).skipped).toContain('platby');
    expect(statusFor(t)).toBe('done');
  });
});

describe('afterFailure', () => {
  it.each([
    ['offline', 2, null, 'pending', 2],
    ['stop', 2, 'done', 'pending', 2],
    ['retry', 0, null, 'pending', 1],
    ['retry', 1, 'done', 'pending', 2],
    ['retry', 2, null, 'error', 3],
    ['retry', 2, 'review', 'review', 3],
    ['permanent', 0, null, 'error', 0],
    ['permanent', 0, 'done', 'done', 0],
  ] as const)('%s at %i attempts, before %s', (kind, attempts, previousStatus, status, attemptsAfter) => {
    expect(afterFailure({ attempts, previousStatus }, kind)).toEqual({ status, attempts: attemptsAfter });
  });
});

describe('isCounted', () => {
  const receipt = { totalHalere: 100, currency: 'CZK', duplicateOf: null };
  it.each([
    [{}, true],
    [{ currency: null }, true],
    [{ currency: ' Kč ' }, true],
    [{ currency: 'EUR' }, false],
    [{ totalHalere: null }, false],
    [{ totalHalere: 0 }, false],
    [{ totalHalere: -100 }, true],
    [{ duplicateOf: 'a' }, false],
  ])('%j is %s', (patch, expected) => {
    expect(isCounted({ ...receipt, ...patch })).toBe(expected);
  });
});
