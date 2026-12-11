import { findDuplicates } from './duplicates';
import type { DuplicateKeys } from './duplicates';

const base: DuplicateKeys = {
  id: 'x',
  companyId: '11111111',
  store: '1',
  cashDesk: '2',
  date: '2026-03-14',
  time: '10:42',
  document: '1234567',
  totalHalere: 3000,
  countable: true,
  notDuplicate: false,
};
const find = (...patches: Partial<DuplicateKeys>[]) =>
  Object.fromEntries(findDuplicates(patches.map((patch, i) => ({ ...base, id: 'abcd'[i], ...patch }))));

const noCompany = { companyId: null };
const noTime = { time: null };
const noDocument = { document: null };

describe('findDuplicates', () => {
  it('a receipt is not a duplicate of itself', () => expect(find({})).toEqual({}));

  it.each<[string, Partial<DuplicateKeys>, Partial<DuplicateKeys>]>([
    ['same receipt without cash desk and with a different total', noTime, { ...noTime, cashDesk: null, totalHalere: 1 }],
    ['a missing store on the older one', { ...noTime, store: null }, { ...noTime, totalHalere: 1 }],
    ['same receipt with the number read differently', {}, { document: '7654321' }],
    ['date, number and total without a company id', { ...noCompany, ...noTime }, noTime],
    ['date, number and total from another cash desk', noTime, { ...noTime, cashDesk: '9' }],
    ['date, time and total without a number', noDocument, {}],
    ['an unreadable character in the number and a different total', { ...noTime, document: 'L?1' }, { ...noTime, document: 'L?1', totalHalere: 1 }],
  ])('%s', (_name, older, newer) => {
    expect(find(older, newer)).toEqual({ b: 'a' });
  });

  it.each<[string, Partial<DuplicateKeys>, Partial<DuplicateKeys>]>([
    ['two different purchases the same day are not duplicates', {}, { document: '7', time: '18:00', totalHalere: 1 }],
    ['another day', {}, { date: '2026-03-15' }],
    ['another company with a different total', noTime, { ...noTime, companyId: '2', totalHalere: 1 }],
    ['another store with a different total', noTime, { ...noTime, store: '9', totalHalere: 1 }],
    ['another cash desk with a different total', noTime, { ...noTime, cashDesk: '9', totalHalere: 1 }],
    ['both without a company id and with a different total', { ...noCompany, ...noTime }, { ...noCompany, ...noTime, totalHalere: 1 }],
    ['numbers that differ only at the beginning', { ...noTime, document: '10 L?1' }, { ...noTime, document: '20 L?1' }],
    ['both without a number and time', { ...noDocument, ...noTime }, { ...noDocument, ...noTime }],
    ['both without a total and a company id', { ...noCompany, totalHalere: null }, { ...noCompany, totalHalere: null }],
    ['both without a time and with different numbers', noTime, { ...noTime, document: '7' }],
    ['another time without numbers', noDocument, { ...noDocument, time: '18:00' }],
  ])('not: %s', (_name, older, newer) => {
    expect(find(older, newer)).toEqual({});
  });

  describe.each<[string, Partial<DuplicateKeys>, Partial<DuplicateKeys>, Record<string, string>]>([
    ['the older one', { date: null }, {}, { a: 'b' }],
    ['the newer one', {}, { date: null }, { b: 'a' }],
    ['both', { date: null }, { date: null }, { b: 'a' }],
  ])('without a date on %s', (_name, older, newer, duplicate) => {
    it('the same number and total are a duplicate', () => {
      expect(find(older, newer)).toEqual(duplicate);
    });

    it.each(['companyId', 'store', 'cashDesk', 'time'] as const)('a missing %s does not matter', (key) => {
      expect(find({ ...older, [key]: null }, newer)).toEqual(duplicate);
      expect(find(older, { ...newer, [key]: null })).toEqual(duplicate);
    });

    it.each([
      { companyId: '2' },
      { store: '9' },
      { cashDesk: '9' },
      { time: '18:00' },
      { document: '7' },
      { document: null },
      { totalHalere: 1 },
      { totalHalere: null },
    ])('not a duplicate with %j', (patch) => {
      expect(find(older, { ...newer, ...patch })).toEqual({});
    });

    it('two missing numbers or totals are not the same', () => {
      expect(find({ ...older, document: null }, { ...newer, document: null })).toEqual({});
      expect(find({ ...older, totalHalere: null }, { ...newer, totalHalere: null })).toEqual({});
    });
  });

  it('one without a date does not join purchases from different days', () => {
    const [first, second] = [{ ...noTime, date: '2026-03-01' }, { ...noTime, date: '2026-03-08' }];
    const undated = { ...noTime, date: null };
    expect(find(first, undated, second)).toEqual({ b: 'a' });
    expect(find(undated, first, second)).toEqual({ a: 'b' });
  });

  it('a dated one outside the total is a duplicate of a later countable one without a date', () => {
    expect(find({ countable: false }, { date: null })).toEqual({ a: 'b' });
  });

  it('copies all point to the first one', () => {
    expect(find({}, {}, {})).toEqual({ b: 'a', c: 'a' });
  });

  it('a receipt declared not a duplicate stays, and neither the older one nor others are affected', () => {
    expect(find({}, { notDuplicate: true })).toEqual({});
    expect(find({}, { notDuplicate: true }, {})).toEqual({ c: 'a' });
  });

  describe('three copies of which the first and the last share nothing', () => {
    const byNumber = { ...noTime, document: '1' };
    const byBoth = { document: '1' };
    const byTime = { document: '2' };

    it('both point to the first one', () => {
      expect(find(byNumber, byBoth, byTime)).toEqual({ b: 'a', c: 'a' });
    });

    it('also when the last two are outside the total', () => {
      const outside = { countable: false };
      expect(find(byNumber, { ...byBoth, ...outside }, { ...byTime, ...outside })).toEqual({ b: 'a', c: 'a' });
    });

    it('a copy newer than a receipt outside the total still leads to an older original', () => {
      const original = { ...byNumber, notDuplicate: true };
      expect(find(original, { ...byTime, countable: false }, byBoth)).toEqual({ b: 'a', c: 'a' });
    });

    it('without the first one, the last points to the middle one', () => {
      expect(find(byBoth, byTime)).toEqual({ b: 'a' });
    });

    it('a middle one declared not a duplicate is an original', () => {
      expect(find(byNumber, { ...byBoth, notDuplicate: true }, byTime)).toEqual({ c: 'b' });
    });
  });

  describe('a receipt outside the total', () => {
    const outside = { countable: false };

    it('is a duplicate of a later countable one, never the other way round', () => {
      expect(find(outside, {})).toEqual({ a: 'b' });
      expect(find(outside, {}, {})).toEqual({ a: 'b', c: 'b' });
      expect(find({}, outside)).toEqual({ b: 'a' });
    });

    it('is not an original even for another one outside', () => {
      expect(find(outside, outside)).toEqual({});
    });

    it('is not flagged when declared not a duplicate', () => {
      expect(find({ ...outside, notDuplicate: true }, {})).toEqual({});
    });

    it('is not flagged because of a later one declared not a duplicate', () => {
      expect(find(outside, { notDuplicate: true })).toEqual({});
      expect(find(outside, { notDuplicate: true }, {})).toEqual({ c: 'b' });
    });

    it('is flagged because of an earlier one declared not a duplicate', () => {
      expect(find({ notDuplicate: true }, outside)).toEqual({ b: 'a' });
    });
  });
});
