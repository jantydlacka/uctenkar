import { CATEGORIES } from './categories';
import {
  categoryLabel,
  formatAmount,
  formatPrinted,
  monthNotes,
  photoCount,
  skippedLabel,
  statusLabel,
  waitingLabel,
} from './labels';
import type { Status } from './status';

describe('plural forms', () => {
  it.each([
    [0, '0 fotek'],
    [1, '1 fotka'],
    [2, '2 fotky'],
    [4, '4 fotky'],
    [5, '5 fotek'],
    [22, '22 fotek'],
  ])('%s -> %s', (count, expected) => {
    expect(photoCount(count)).toBe(expected);
  });

  it.each([
    [1, '1 účtenka čeká na odeslání'],
    [2, '2 účtenky čekají na odeslání'],
    [5, '5 účtenek čeká na odeslání'],
  ])('%s -> %s', (count, expected) => {
    expect(waitingLabel(count)).toBe(expected);
  });
});

describe('monthNotes', () => {
  it('leaves out zeros', () => {
    expect(monthNotes({ unprocessed: 0, review: 0, duplicates: 0 })).toBe('');
    expect(monthNotes({ unprocessed: 0, review: 3, duplicates: 0 })).toBe('3 ke kontrole');
  });

  it.each([
    [1, '1 nezpracovaná · 1 ke kontrole · 1 duplicita'],
    [3, '3 nezpracované · 3 ke kontrole · 3 duplicity'],
    [5, '5 nezpracovaných · 5 ke kontrole · 5 duplicit'],
  ])('%s of each', (n, expected) => {
    expect(monthNotes({ unprocessed: n, review: n, duplicates: n })).toBe(expected);
  });
});

describe('statusLabel', () => {
  const label = (patch: object) =>
    statusLabel({ status: 'done', totalHalere: 100, currency: 'CZK', duplicateOf: null, ...patch });

  it.each<[Status, string]>([
    ['draft', 'Rozfocená'],
    ['pending', 'Čeká na odeslání'],
    ['processing', 'Přepisuje se'],
    ['done', 'Hotová'],
    ['review', 'Ke kontrole'],
    ['error', 'Nepřepsaná'],
  ])('%s -> %s', (status, expected) => {
    expect(label({ status })).toBe(expected);
  });

  it('says what is missing from the total', () => {
    expect(label({ status: 'review', totalHalere: null })).toBe('Ke kontrole · není v součtu');
    expect(label({ status: 'review', currency: 'EUR' })).toBe('Ke kontrole · není v součtu');
    expect(label({ duplicateOf: 'a' })).toBe('Duplicita · není v součtu');
    expect(label({ status: 'review', duplicateOf: 'a' })).toBe('Ke kontrole · duplicita · není v součtu');
    expect(label({ status: 'pending', duplicateOf: 'a' })).toBe('Čeká na odeslání · duplicita · není v součtu');
    expect(label({ status: 'pending', currency: 'EUR' })).toBe('Čeká na odeslání · není v součtu');
  });

  it('a receipt without a transcript is not reported as missing from the total', () => {
    expect(label({ status: 'pending', totalHalere: null })).toBe('Čeká na odeslání');
    expect(label({ status: 'error', totalHalere: null })).toBe('Nepřepsaná');
  });
});

describe('categoryLabel', () => {
  it('names clothes and shoes', () => {
    expect(categoryLabel('obleceni-obuv')).toBe('Oblečení a obuv');
  });

  it.each(CATEGORIES)('%s has a Czech name', (category) => {
    expect(categoryLabel(category)).toMatch(/^\p{Lu}[^/]+$/u);
  });

  it('every name is different', () => {
    expect(new Set(CATEGORIES.map(categoryLabel)).size).toBe(CATEGORIES.length);
  });

  it('an unknown one stays', () => {
    expect(categoryLabel('hobby/ryby')).toBe('hobby/ryby');
  });
});

describe('skippedLabel', () => {
  it('is null for nothing', () => {
    expect(skippedLabel([])).toBeNull();
  });

  it('names the checks, each check of VAT on its own', () => {
    expect(skippedLabel(['soucet_polozek', 'dph_po_sazbach', 'dph_radek', 'platby'])).toBe(
      'Nekontrolováno: součet položek, součty po sazbách DPH, základ a DPH v rekapitulaci, zaplacená částka.',
    );
    expect(skippedLabel(['dph_sazba_chybi'])).toBe('Nekontrolováno: sazby DPH u položek.');
  });

  it('does not show the internal name of a check it does not know', () => {
    expect(skippedLabel(['novy_test'])).toBe('Nekontrolováno: další údaje.');
  });
});

describe('amounts', () => {
  it.each([null, 'CZK', 'Kč'])('in currency %s are crowns', (currency) => {
    expect(formatAmount(123450, currency)).toBe('1 234,50 Kč');
  });

  it('in a foreign currency are not crowns', () => {
    expect(formatAmount(-1250, 'EUR')).toBe('−12,50 EUR');
  });

  it('as printed are read exactly, or left alone', () => {
    expect(formatPrinted('-12.5', null)).toBe('−12,50 Kč');
    expect(formatPrinted('12,?0', null)).toBe('12,?0');
  });
});
