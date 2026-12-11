import { localDate, localDateTime } from './localTime';

describe('local time', () => {
  it.each([
    ['late evening', '2026-03-14T22:59:58Z', '2026-03-14T23:59:58'],
    ['after midnight, still yesterday in UTC', '2026-03-14T23:05:09Z', '2026-03-15T00:05:09'],
    ['New Year, still last year in UTC', '2026-12-31T23:30:00Z', '2027-01-01T00:30:00'],
    ['summer time', '2026-06-30T22:30:00Z', '2026-07-01T00:30:00'],
    ['just before summer time', '2026-03-29T00:59:59Z', '2026-03-29T01:59:59'],
    ['just after the change to summer time', '2026-03-29T01:00:00Z', '2026-03-29T03:00:00'],
  ])('%s', (_, utc, local) => {
    expect(localDateTime(new Date(utc))).toBe(local);
    expect(localDate(new Date(utc))).toBe(local.slice(0, 10));
  });
});
