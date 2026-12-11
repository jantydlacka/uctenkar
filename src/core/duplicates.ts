export type DuplicateKeys = {
  id: string;
  companyId: string | null;
  store: string | null;
  cashDesk: string | null;
  date: string | null;
  time: string | null;
  document: string | null;
  totalHalere: number | null;
  notDuplicate: boolean;
};

const same = <T>(a: T | null, b: T | null): boolean => a !== null && a === b;
const differ = <T>(a: T | null, b: T | null): boolean => a !== null && b !== null && a !== b;

const isSamePurchase = (a: DuplicateKeys, b: DuplicateKeys): boolean => {
  if (!same(a.date, b.date)) return false;
  const sameDocument = same(a.document, b.document);
  const sameTotal = same(a.totalHalere, b.totalHalere);
  const sameTill =
    same(a.companyId, b.companyId) && !differ(a.store, b.store) && !differ(a.cashDesk, b.cashDesk);
  return (
    (sameDocument && sameTill) || (sameDocument && sameTotal) || (same(a.time, b.time) && sameTotal)
  );
};

/** Maps each duplicate to its original. `receipts` go from the first one inserted. */
export const findDuplicates = (receipts: DuplicateKeys[]): Map<string, string> => {
  const duplicates = new Map<string, string>();
  const originals: DuplicateKeys[] = [];
  for (const receipt of receipts) {
    const original = receipt.notDuplicate
      ? undefined
      : originals.find((earlier) => isSamePurchase(earlier, receipt));
    if (original) duplicates.set(receipt.id, original.id);
    else originals.push(receipt);
  }
  return duplicates;
};
