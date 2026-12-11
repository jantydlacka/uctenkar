import { monthOf } from './overview';

const TAKEN = '2026-05-02T08:00:00';

it.each([
  ['2026-03-14', '2026-03'],
  [null, '2026-05'],
  ['14. 3. 2026', '2026-05'],
  ['2026-13-01', '2026-05'],
  ['2026-0?-14', '2026-05'],
])('month of a receipt dated %s is %s', (date, month) => {
  expect(monthOf({ date, takenAt: TAKEN })).toBe(month);
});
