import { formatCzk, formatHalere, parseDecimal, toHalere } from './money';
import type { Overview, ReceiptRow } from './overview';
import { isCounted } from './status';
import type { Status } from './status';
import { isCzechCurrency } from './validate';

/** The form for 1, for 2–4 and for the rest. */
type Forms = [one: string, few: string, many: string];

const form = (count: number, [one, few, many]: Forms): string => {
  if (count === 1) return one;
  return count >= 2 && count <= 4 ? few : many;
};

const counted = (count: number, forms: Forms): string => `${count} ${form(count, forms)}`;

export const photoCount = (count: number): string => counted(count, ['fotka', 'fotky', 'fotek']);

export const waitingLabel = (count: number): string =>
  counted(count, [
    'účtenka čeká na odeslání',
    'účtenky čekají na odeslání',
    'účtenek čeká na odeslání',
  ]);

export const monthNotes = ({
  unprocessed,
  review,
  duplicates,
}: Pick<Overview, 'unprocessed' | 'review' | 'duplicates'>): string =>
  [
    unprocessed > 0 && counted(unprocessed, ['nezpracovaná', 'nezpracované', 'nezpracovaných']),
    review > 0 && `${review} ke kontrole`,
    duplicates > 0 && counted(duplicates, ['duplicita', 'duplicity', 'duplicit']),
  ]
    .filter(Boolean)
    .join(' · ');

const STATUS_LABELS: Record<Status, string> = {
  draft: 'Rozfocená',
  pending: 'Čeká na odeslání',
  processing: 'Přepisuje se',
  done: 'Hotová',
  review: 'Ke kontrole',
  error: 'Nepřepsaná',
};

type Labelled = Pick<ReceiptRow, 'status' | 'totalHalere' | 'currency' | 'duplicateOf'>;

export const statusLabel = (receipt: Labelled): string => {
  const { status, duplicateOf } = receipt;
  const label = STATUS_LABELS[status];
  if (duplicateOf !== null) {
    return status === 'done' ? 'Duplicita · není v součtu' : `${label} · duplicita · není v součtu`;
  }
  // Without any transcript yet, the missing amount goes without saying.
  const hasAmount = status === 'done' || status === 'review' || receipt.totalHalere !== null;
  return hasAmount && !isCounted(receipt) ? `${label} · není v součtu` : label;
};

const CATEGORY_LABELS: Record<string, string> = {
  'potraviny/pecivo': 'Pečivo',
  'potraviny/uzeniny': 'Uzeniny',
  'potraviny/mlecne': 'Mléčné výrobky',
  'potraviny/maso': 'Maso',
  'potraviny/ovoce-zelenina': 'Ovoce a zelenina',
  'potraviny/slane': 'Slané',
  'potraviny/sladke': 'Sladké',
  'potraviny/trvanlive': 'Trvanlivé potraviny',
  'potraviny/vejce': 'Vejce',
  'napoje/nealko': 'Nealkoholické nápoje',
  'napoje/pivo': 'Pivo',
  'napoje/alkohol': 'Alkohol',
  'potraviny/detska-vyziva': 'Dětská výživa',
  'obaly/zaloha': 'Zálohy na obaly',
  drogerie: 'Drogerie',
  domacnost: 'Domácnost',
  'obleceni-obuv': 'Oblečení a obuv',
  ostatni: 'Ostatní',
};

export const categoryLabel = (category: string): string => CATEGORY_LABELS[category] ?? category;

const CHECK_LABELS: Record<string, string> = {
  soucet_polozek: 'součet položek',
  zaokrouhleni: 'zaokrouhlení',
  platby: 'zaplacená částka',
  cena_radku: 'ceny některých položek',
  datum_mimo_rozsah: 'datum nákupu',
  dph_po_sazbach: 'součty po sazbách DPH',
  dph_radek: 'základ a DPH v rekapitulaci',
  dph_sazba_chybi: 'sazby DPH u položek',
};

export const skippedLabel = (checks: string[]): string | null => {
  if (checks.length === 0) return null;
  const names = new Set(checks.map((check) => CHECK_LABELS[check] ?? 'další údaje'));
  return `Nekontrolováno: ${[...names].join(', ')}.`;
};

export const formatAmount = (halere: number, currency: string | null): string =>
  isCzechCurrency(currency) ? formatCzk(halere) : `${formatHalere(halere)} ${currency}`;

/** An amount as printed on the receipt; unreadable text stays as it is. */
export const formatPrinted = (text: string, currency: string | null): string => {
  const scaled = parseDecimal(text);
  return scaled === null ? text : formatAmount(toHalere(scaled), currency);
};
