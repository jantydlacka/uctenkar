import { isCounted } from './status';
import type { Status } from './status';

export type ReceiptRow = {
  id: string;
  status: Status;
  /** Local time without a zone. */
  takenAt: string;
  /** Null also when the printed one is not possible. */
  date: string | null;
  shop: string | null;
  currency: string | null;
  totalHalere: number | null;
  /** Discounts on the whole receipt, a negative number. */
  documentDiscountHalere: number;
  error: string | null;
  duplicateOf: string | null;
};

export type ItemAmount = { receiptId: string; category: string; halere: number | null };

export type Overview = {
  total: number;
  /** Receipts missing from the total, except duplicates. */
  unprocessed: number;
  /** Except duplicates, which cannot be confirmed. */
  review: number;
  duplicates: number;
  categories: { category: string; halere: number }[];
  documentDiscounts: number;
  /** The rest of the total, which no category or discount explains. */
  unassigned: number;
  receipts: ReceiptRow[];
};

type Dated = Pick<ReceiptRow, 'date' | 'takenAt'>;

const dayOf = ({ date, takenAt }: Dated): string => date ?? takenAt.slice(0, 10);

export const monthOf = (receipt: Dated): string => dayOf(receipt).slice(0, 7);

const byDayDescending = (a: ReceiptRow, b: ReceiptRow): number => {
  const [dayA, dayB] = [dayOf(a), dayOf(b)];
  if (dayA === dayB) return 0;
  return dayA < dayB ? 1 : -1;
};

const sumCategories = (items: ItemAmount[]): Overview['categories'] => {
  const sums = new Map<string, number>();
  for (const { category, halere } of items) {
    if (halere !== null) sums.set(category, (sums.get(category) ?? 0) + halere);
  }
  return [...sums]
    .map(([category, halere]) => ({ category, halere }))
    .sort((a, b) => b.halere - a.halere);
};

const add = (amounts: number[]): number => amounts.reduce((sum, amount) => sum + amount, 0);

/** `receipts` go from the last one inserted, `items` may belong to any receipt. */
export const buildOverview = (month: string, receipts: ReceiptRow[], items: ItemAmount[]): Overview => {
  const ofMonth = receipts.filter((receipt) => monthOf(receipt) === month).sort(byDayDescending);
  const counted = ofMonth.filter(isCounted);
  const countedIds = new Set(counted.map((receipt) => receipt.id));

  const total = add(counted.map((receipt) => receipt.totalHalere ?? 0));
  const categories = sumCategories(items.filter((item) => countedIds.has(item.receiptId)));
  const documentDiscounts = add(counted.map((receipt) => receipt.documentDiscountHalere));
  const duplicates = ofMonth.filter((receipt) => receipt.duplicateOf !== null).length;

  return {
    total,
    unprocessed: ofMonth.length - counted.length - duplicates,
    review: ofMonth.filter((receipt) => receipt.status === 'review' && receipt.duplicateOf === null).length,
    duplicates,
    categories,
    documentDiscounts,
    unassigned: total - add(categories.map((category) => category.halere)) - documentDiscounts,
    receipts: ofMonth,
  };
};
