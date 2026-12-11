import { chooseMonth, formatDate, formatMonth } from './months';

describe('formatDate', () => {
  it.each([
    ['2026-03-01', '1. 3. 2026'],
    ['2026-12-31', '31. 12. 2026'],
    ['2026-03-01T09:05:00', '1. 3. 2026'],
    ['soon', 'soon'],
  ])('%s -> %s', (date, expected) => {
    expect(formatDate(date)).toBe(expected);
  });
});

describe('formatMonth', () => {
  it.each([
    ['2026-01', 'Leden 2026'],
    ['2026-07', 'Červenec 2026'],
    ['2026-12', 'Prosinec 2026'],
  ])('%s -> %s', (month, expected) => {
    expect(formatMonth(month)).toBe(expected);
  });
});

describe('chooseMonth', () => {
  it('without receipts is the current month with nowhere to go', () => {
    expect(chooseMonth(null, [], '2026-12')).toEqual({ month: '2026-12', previous: null, next: null });
  });

  it('starts at the current month even when it is empty', () => {
    expect(chooseMonth(null, ['2026-10'], '2026-12')).toEqual({ month: '2026-12', previous: '2026-11', next: null });
  });

  it('goes through empty months one by one', () => {
    expect(chooseMonth('2026-11', ['2026-10'], '2026-12')).toEqual({
      month: '2026-11',
      previous: '2026-10',
      next: '2026-12',
    });
  });

  it('goes over the new year both ways', () => {
    const months = ['2027-02', '2026-11'];
    expect(chooseMonth('2026-12', months, '2027-02').next).toBe('2027-01');
    expect(chooseMonth('2027-01', months, '2027-02').previous).toBe('2026-12');
  });

  it('does not go before the oldest receipt', () => {
    expect(chooseMonth('2026-10', ['2026-10'], '2026-12').previous).toBeNull();
  });

  it('goes to a receipt newer than the clock of the phone', () => {
    expect(chooseMonth(null, ['2027-01'], '2026-12').next).toBe('2027-01');
  });

  it.each([
    ['2020-01', '2026-10'],
    ['2030-01', '2026-12'],
  ])('%s, whose receipts are gone, becomes %s', (wanted, month) => {
    expect(chooseMonth(wanted, ['2026-10'], '2026-12').month).toBe(month);
  });
});
