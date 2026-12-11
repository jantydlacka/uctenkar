export type DuplicateKeys = {
  id: string;
  companyId: string | null;
  store: string | null;
  cashDesk: string | null;
  date: string | null;
  time: string | null;
  document: string | null;
  totalHalere: number | null;
  /** Would be in the month total if it is not a duplicate. */
  countable: boolean;
  /** The user said so. */
  notDuplicate: boolean;
};

const same = <T>(a: T | null, b: T | null): boolean => a !== null && a === b;
const differ = <T>(a: T | null, b: T | null): boolean => a !== null && b !== null && a !== b;

const isSamePurchase = (a: DuplicateKeys, b: DuplicateKeys): boolean => {
  if (differ(a.date, b.date)) return false;
  const sameDocument = same(a.document, b.document);
  const sameTotal = same(a.totalHalere, b.totalHalere);
  const tillMayBeSame = !differ(a.store, b.store) && !differ(a.cashDesk, b.cashDesk);
  if (a.date === null || b.date === null) {
    const nothingDiffers =
      tillMayBeSame && !differ(a.companyId, b.companyId) && !differ(a.time, b.time);
    return sameDocument && sameTotal && nothingDiffers;
  }
  const sameTill = same(a.companyId, b.companyId) && tillMayBeSame;
  return (
    (sameDocument && sameTill) || (sameDocument && sameTotal) || (same(a.time, b.time) && sameTotal)
  );
};

/**
 * Maps each duplicate to its original. `receipts` go from the first one inserted.
 * The best read ones come first: a misread copy never takes a good one out of the total or its month.
 */
export const findDuplicates = (receipts: DuplicateKeys[]): Map<string, string> => {
  const inserted = receipts.map((receipt, order) => ({ ...receipt, order }));
  type Inserted = (typeof inserted)[number];
  const copies: { receipt: Inserted; original: Inserted }[] = [];

  const originalOf = (receipt: Inserted): Inserted | undefined =>
    copies.find(
      (copy) =>
        isSamePurchase(copy.receipt, receipt) &&
        // The user looked at the later one and called it a different purchase.
        !(copy.original.notDuplicate && copy.original.order > receipt.order),
    )?.original;

  const ordered = [
    ...inserted.filter((receipt) => receipt.countable && receipt.date !== null),
    ...inserted.filter((receipt) => receipt.countable && receipt.date === null),
    ...inserted.filter((receipt) => !receipt.countable),
  ];
  for (const receipt of ordered) {
    const original = receipt.notDuplicate ? undefined : originalOf(receipt);
    if (original) copies.push({ receipt, original });
    else if (receipt.countable) copies.push({ receipt, original: receipt });
  }
  return new Map(
    copies
      .filter(({ receipt, original }) => receipt !== original)
      .map(({ receipt, original }) => [receipt.id, original.id]),
  );
};
