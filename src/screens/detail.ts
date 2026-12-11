import { categoryLabel, formatAmount, formatPrinted } from '../core/labels';
import { parseDecimal } from '../core/money';
import { isCounted } from '../core/status';
import type { TranscriptItem } from '../core/transcript';
import type { Db } from '../data/db';
import { getReceipt } from '../data/receipts';
import type { ReceiptDetail, ReceiptItem } from '../data/receipts';

export type DetailData = { receipt: ReceiptDetail; original: ReceiptDetail | null };

/** Null when there is no such receipt. */
export const loadDetail = async (db: Db, id: string): Promise<DetailData | null> => {
  const receipt = await getReceipt(db, id);
  if (!receipt) return null;
  return { receipt, original: receipt.duplicateOf === null ? null : await getReceipt(db, receipt.duplicateOf) };
};

export type Action = 'confirm' | 'notDuplicate' | 'retry' | 'delete';

export const allowedActions = (receipt: ReceiptDetail): Action[] => {
  const { status, duplicateOf } = receipt;
  const actions: Action[] = [];
  if (status === 'review' && isCounted(receipt)) actions.push('confirm');
  if (duplicateOf !== null) actions.push('notDuplicate');
  else if (status === 'done' || status === 'review' || status === 'error') actions.push('retry');
  return [...actions, 'delete'];
};

export type Question = { title: string; message: string; confirm: string };

/**
 * What to ask before sending it again; null to send at once. Without a transcript, the last failure may be
 * the app's own (a photo it cannot read), so it may not be sent, or never have been.
 */
export const retryQuestion = ({ status, transcript, attempts, error }: ReceiptDetail): Question | null => {
  if (transcript !== null || status === 'done' || status === 'review') {
    return {
      title: 'Přepsat účtenku znovu?',
      message: 'Účtenka se znovu odešle k přepisu a přepis se znovu zaplatí z vašeho účtu.',
      confirm: 'Odeslat znovu',
    };
  }
  if (attempts === 0 && error === null) return null;
  return {
    title: 'Zkusit účtenku znovu?',
    message: 'Pokud to půjde, účtenka se odešle k přepisu a odeslání se zaplatí z vašeho účtu.',
    confirm: 'Odeslat',
  };
};

/** The queue may already be paying for the transcript of a receipt in `processing`. */
export const deletionText = ({ status }: ReceiptDetail): string =>
  status === 'processing'
    ? 'Účtenka i její fotky se smažou natrvalo. Přepis už možná probíhá a zaplatí se.'
    : 'Účtenka i její fotky se smažou natrvalo.';

export type Line = { name: string; amount: string };
export type ItemLine = Line & { note: string };

const UNREADABLE = 'nečitelné';

const ONE = parseDecimal('1');

const quantityNote = (quantity: string | null, source: TranscriptItem | undefined, currency: string | null) => {
  if (quantity === null || parseDecimal(quantity) === ONE) return null;
  const amount = `${quantity.replace('.', ',')}${source?.jednotka ? ` ${source.jednotka.toLowerCase()}` : ''}`;
  return source?.cena_za_jednotku ? `${amount} × ${formatPrinted(source.cena_za_jednotku, currency)}` : amount;
};

const itemLine = (item: ReceiptItem, source: TranscriptItem | undefined, currency: string | null): ItemLine => {
  const discounts = source?.slevy ?? [];
  const notes = [
    quantityNote(item.quantity, source, currency),
    discounts.length > 0 && source?.cena ? `před slevou ${formatPrinted(source.cena, currency)}` : null,
    ...discounts.map(({ castka }) =>
      castka === null ? 'sleva nečitelná' : `sleva ${formatPrinted(castka, currency)}`,
    ),
    categoryLabel(item.category),
  ];
  return {
    name: item.name ?? 'Položka bez názvu',
    amount: item.halere === null ? UNREADABLE : formatAmount(item.halere, currency),
    note: notes.filter((note) => note !== null).join(' · '),
  };
};

export const itemLines = ({ items, transcript, currency }: ReceiptDetail): ItemLine[] =>
  items.map((item, index) => itemLine(item, transcript?.polozky[index], currency));

/** Discounts on the whole receipt. */
export const discountLines = ({ transcript, currency }: ReceiptDetail): Line[] =>
  (transcript?.slevy_dokladu ?? []).map(({ nazev, castka }) => ({
    name: nazev ?? 'Sleva na doklad',
    amount: castka === null ? UNREADABLE : formatPrinted(castka, currency),
  }));

export const vatLines = ({ transcript, currency }: ReceiptDetail): Line[] =>
  (transcript?.dph_rekapitulace ?? []).flatMap(({ sazba, dph }) =>
    sazba === null || dph === null
      ? []
      : [{ name: `DPH ${sazba} %`, amount: formatPrinted(dph, currency) }],
  );
