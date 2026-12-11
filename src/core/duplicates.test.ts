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
    ['an unreadable character in the date', { ...noTime, date: '2026-0?-14' }, { ...noTime, date: '2026-0?-14' }],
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
    ['both without a date', { date: null }, { date: null }],
    ['both without a total and a company id', { ...noCompany, totalHalere: null }, { ...noCompany, totalHalere: null }],
    ['both without a time and with different numbers', noTime, { ...noTime, document: '7' }],
    ['another time without numbers', noDocument, { ...noDocument, time: '18:00' }],
  ])('not: %s', (_name, older, newer) => {
    expect(find(older, newer)).toEqual({});
  });

  it('copies all point to the first one', () => {
    expect(find({}, {}, {})).toEqual({ b: 'a', c: 'a' });
  });

  it('a receipt declared not a duplicate stays, and neither the older one nor others are affected', () => {
    expect(find({}, { notDuplicate: true })).toEqual({});
    expect(find({}, { notDuplicate: true }, {})).toEqual({ c: 'a' });
  });

  it('a duplicate never points to another duplicate', () => {
    const [a, b, c] = [
      { ...noTime, document: '1' },
      { document: '1' },
      { document: '2' }, // same time as b, which is itself a duplicate; a has no time
    ];
    expect(find(a, b, c)).toEqual({ b: 'a' });
  });
});
