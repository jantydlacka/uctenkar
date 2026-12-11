const NAMES = [
  'Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen',
  'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec',
];

/** Takes `YYYY-MM-DD`, also with a time. */
export const formatDate = (date: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return match ? `${Number(match[3])}. ${Number(match[2])}. ${match[1]}` : date;
};

/** Takes `YYYY-MM`. */
export const formatMonth = (month: string): string => {
  const [year, number] = month.split('-');
  return `${NAMES[Number(number) - 1]} ${year}`;
};

const shift = (month: string, by: 1 | -1): string => {
  const [year, number] = month.split('-').map(Number);
  const count = year * 12 + number - 1 + by;
  return `${String(Math.floor(count / 12)).padStart(4, '0')}-${String((count % 12) + 1).padStart(2, '0')}`;
};

export type MonthChoice = { month: string; previous: string | null; next: string | null };

/** The month to show: the wanted one, if it lies between the receipts and the current month. */
export const chooseMonth = (wanted: string | null, withReceipts: string[], current: string): MonthChoice => {
  const known = [...withReceipts, current].sort();
  const [first, last] = [known[0], known[known.length - 1]];
  let month = wanted ?? current;
  if (month < first) month = first;
  if (month > last) month = last;
  return {
    month,
    previous: month > first ? shift(month, -1) : null,
    next: month < last ? shift(month, 1) : null,
  };
};
