import { formatScaled, parseDecimal, toHalere } from './money';
import type { Transcript, TranscriptItem } from './transcript';

// Never check `dph == zaklad × sazba`: the till rounds VAT per item, so printed VAT
// legitimately differs from base × rate by a haléř.

export type Finding = { check: string; text: string; severity: 'error' | 'warning' };
export type ValidateResult = { findings: Finding[]; skipped: string[] };

const OLDEST_DATE = '2015-01-01';
const CZECH_CURRENCIES = ['czk', 'kč', 'kc'];
const VAT_CHECKS = ['dph_po_sazbach', 'dph_radek', 'dph_sazba_chybi'];

/** A receipt without a printed currency is taken as Czech. */
export const isCzechCurrency = (currency: string | null): boolean =>
  currency === null || CZECH_CURRENCIES.includes(currency.trim().toLowerCase());

// bigint = value scaled by 10^4, null = not on the receipt, undefined = unreadable text.
type Amount = bigint | null | undefined;

type ParsedItem = {
  source: TranscriptItem;
  name: string;
  quantity: Amount;
  unitPrice: Amount;
  price: Amount;
  discounts: Amount[];
};
type ParsedRow = { rate: number | null; base: Amount; vat: Amount; total: Amount };
type Parsed = {
  total: Amount;
  rounding: Amount;
  due: Amount;
  items: ParsedItem[];
  receiptDiscounts: Amount[];
  payments: { paid: Amount; returned: Amount }[];
  recap: ParsedRow[] | null;
};

type Report = {
  add: (check: string, text: string, severity?: Finding['severity']) => void;
  skip: (check: string) => void;
};

const money = (value: bigint): string => formatScaled(value, 4, 2);

// Absent counts as zero; unreadable stays unreadable.
const orZero = (amount: Amount): bigint | undefined => (amount === null ? 0n : amount);

const sum = (amounts: Amount[]): bigint | undefined => {
  let result = 0n;
  for (const amount of amounts) {
    if (amount === undefined) return undefined;
    result += amount ?? 0n;
  }
  return result;
};

const isDate = (text: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

// EAN-13 mod-10; other lengths and non-digits are not checked.
const eanCheckDigitFits = (ean: string): boolean => {
  if (!/^\d{13}$/.test(ean)) return true;
  const digits = [...ean].map(Number);
  const weighted = digits.slice(0, 12).reduce((acc, digit, i) => acc + digit * (i % 2 ? 3 : 1), 0);
  return (10 - (weighted % 10)) % 10 === digits[12];
};

// Price of a line after its own discounts.
const lineNet = (item: ParsedItem): bigint | undefined => sum([item.price, ...item.discounts]);

const parse = (t: Transcript, report: Report): Parsed => {
  const reported = new Set<string>();
  const read = (raw: string | null, where: string): Amount => {
    if (raw === null) return null;
    const parsed = parseDecimal(raw);
    if (parsed !== null) return parsed;
    if (!reported.has(where)) {
      reported.add(where);
      report.add('necitelna_castka', `Částku „${raw}“ (${where}) nelze přečíst jako číslo.`);
    }
    return undefined;
  };

  return {
    total: read(t.celkem, 'celkem'),
    rounding: read(t.zaokrouhleni, 'zaokrouhlení'),
    due: read(t.k_uhrade, 'k úhradě'),
    items: t.polozky.map((item, index) => {
      const where = `položka ${index + 1}`;
      return {
        source: item,
        name: item.nazev ?? where,
        quantity: read(item.mnozstvi, `${where}, množství`),
        unitPrice: read(item.cena_za_jednotku, `${where}, cena za jednotku`),
        price: read(item.cena, `${where}, cena`),
        discounts: item.slevy.map((d) => read(d.castka, `${where}, sleva`)),
      };
    }),
    receiptDiscounts: t.slevy_dokladu.map((d, i) => read(d.castka, `sleva dokladu ${i + 1}`)),
    payments: t.platby.map((p, i) => ({
      paid: read(p.castka, `platba ${i + 1}`),
      returned: read(p.vraceno, `platba ${i + 1}, vráceno`),
    })),
    recap:
      t.dph_rekapitulace?.map((row, index) => {
        const where = `rekapitulace DPH, řádek ${index + 1}`;
        return {
          rate: row.sazba,
          base: read(row.zaklad, `${where}, základ`),
          vat: read(row.dph, `${where}, DPH`),
          total: read(row.celkem, `${where}, celkem`),
        };
      }) ?? null,
  };
};

const checkTotal = ({ total, items, receiptDiscounts }: Parsed, report: Report) => {
  if (items.length === 0) report.add('chybi_polozky', 'Na účtence nejsou žádné položky.');
  if (total === null) report.add('chybi_celkem', 'Na účtence chybí celková částka.');
  if (total != null && toHalere(total) === 0) report.add('nulove_celkem', 'Celková částka je nula.');
  const itemsSum = sum([...items.map(lineNet), ...receiptDiscounts]);
  if (total === null || total === undefined || itemsSum === undefined) {
    report.skip('soucet_polozek');
  } else if (itemsSum !== total) {
    report.add(
      'soucet_polozek',
      `Součet položek se slevami ${money(itemsSum)} se nerovná celkové částce ${money(total)}.`,
    );
  }
};

// An amount is whole haléře; a third decimal is a misreading, or a thousands dot read as a decimal one.
const checkDecimals = (t: Transcript, report: Report) => {
  const printed: [string | null, string][] = [
    [t.celkem, 'celkem'],
    ...t.polozky.map((item, index): [string | null, string] => [item.cena, `položka ${index + 1}, cena`]),
  ];
  for (const [raw, where] of printed) {
    if (raw !== null && parseDecimal(raw) !== null && /[.,]\d{3,}$/.test(raw.trim())) {
      report.add('desetinna_mista', `Částka „${raw}“ (${where}) má víc než dvě desetinná místa.`);
    }
  }
};

const checkRounding = ({ total, rounding, due }: Parsed, report: Report) => {
  const rounded = orZero(rounding);
  if (total == null || due == null || rounded === undefined) {
    report.skip('zaokrouhleni');
  } else if (total + rounded !== due) {
    report.add(
      'zaokrouhleni',
      `Celkem ${money(total)} + zaokrouhlení ${money(rounded)} se nerovná částce k úhradě ${money(due)}.`,
    );
  }
};

// The one check against an independent figure from the paper.
const checkPayments = ({ due, payments }: Parsed, report: Report) => {
  const paid = sum(payments.flatMap((p) => [p.paid, p.returned === undefined ? undefined : -(p.returned ?? 0n)]));
  if (due == null || payments.length === 0 || paid === undefined) {
    report.skip('platby');
  } else if (paid !== due) {
    report.add('platby', `Zaplaceno ${money(paid)} se nerovná částce k úhradě ${money(due)}.`);
  }
};

const checkLinePrice = ({ name, quantity, unitPrice, price }: ParsedItem, report: Report) => {
  // Most lines print neither; then there is nothing to check, rather than a check left out.
  if (quantity === null && unitPrice === null) return;
  if (quantity == null || unitPrice == null || price == null) {
    report.skip('cena_radku');
    return;
  }
  const expected = quantity * unitPrice; // scale 10^8
  const difference = expected - price * 10_000n;
  // A scale prints weight to three decimals: half a gram at 187.90 per kg is already 0.09 off,
  // so the tolerance is unitPrice / 2000, at least 0.01 (both in scale 10^8 here).
  const tolerance = unitPrice * 5n > 1_000_000n ? unitPrice * 5n : 1_000_000n;
  if ((difference < 0n ? -difference : difference) > tolerance) {
    report.add(
      'cena_radku',
      `${name}: ${formatScaled(quantity, 4, 0)} × ${money(unitPrice)} = ${formatScaled(expected, 8, 2)} se nerovná ceně na řádku ${money(price)}.`,
    );
  }
};

const checkItemLabels = ({ source, name }: ParsedItem, report: Report) => {
  if (source.ean && !eanCheckDigitFits(source.ean)) {
    report.add(
      'ean',
      `${source.ean}: nesedí kontrolní číslice (u kódů začínajících dvojkou je to běžné).`,
      'warning',
    );
  }
  if (source.kategorie_neznama !== null) {
    report.add(
      'neznama_kategorie',
      source.kategorie_neznama === ''
        ? `${name}: chybí kategorie.`
        : `${name}: neznámá kategorie „${source.kategorie_neznama}“.`,
      'warning',
    );
  }
};

const checkDate = (datum: string | null, today: string, report: Report) => {
  if (datum === null) {
    report.skip('datum_mimo_rozsah');
  } else if (!isDate(datum)) {
    report.add('datum_mimo_rozsah', `Datum nákupu „${datum}“ není platné datum.`);
  } else if (datum > today || datum < OLDEST_DATE) {
    report.add('datum_mimo_rozsah', `Datum nákupu ${datum} je mimo rozsah.`);
  }
};

const checkRecapRows = (rows: Map<number | null, ParsedRow>, report: Report) => {
  for (const [rate, { base, vat, total }] of rows) {
    const printedSum = sum([base, vat]);
    if (printedSum === undefined || total === undefined) {
      report.skip('dph_radek');
    } else if (printedSum !== total) {
      report.add(
        'dph_radek',
        `Sazba ${rate ?? '?'} %: základ ${money(base ?? 0n)} + DPH ${money(vat ?? 0n)} se nerovná celkem ${money(total ?? 0n)}.`,
      );
    }
  }
};

const checkRates = (
  items: ParsedItem[],
  rows: Map<number | null, ParsedRow>,
  skipPerRate: boolean,
  report: Report,
) => {
  const perRate = new Map<number | null, bigint | undefined>();
  for (const item of items) {
    const rate = item.source.dph_sazba;
    const net = lineNet(item);
    const runningSum = perRate.has(rate) ? perRate.get(rate) : 0n;
    perRate.set(rate, net === undefined || runningSum === undefined ? undefined : runningSum + net);
  }
  for (const [rate, itemsSum] of perRate) {
    const row = rate === null ? undefined : rows.get(rate);
    if (!row) {
      report.add(
        'dph_sazba_chybi',
        rate === null
          ? 'Položka bez sazby DPH, ačkoli účtenka má rekapitulaci DPH.'
          : `Sazba ${rate} % není v rekapitulaci DPH.`,
      );
      continue;
    }
    if (skipPerRate) continue;
    // Without a printed row total, compare with base + VAT: both printed, nothing computed from items.
    const printed = row.total === null ? sum([row.base, row.vat]) : row.total;
    if (itemsSum === undefined || printed === undefined) {
      report.skip('dph_po_sazbach');
    } else if (itemsSum !== printed) {
      report.add(
        'dph_po_sazbach',
        `Sazba ${rate} %: součet položek ${money(itemsSum)} se nerovná rekapitulaci ${money(printed)}.`,
      );
    }
  }
};

const checkVat = (t: Transcript, { items, recap }: Parsed, report: Report) => {
  if (t.platce_dph === false || recap === null) {
    VAT_CHECKS.forEach(report.skip);
    return;
  }
  // A whole-receipt discount is spread over the rates and the recap does not say how; guessing would
  // produce false findings, so the per-rate check is skipped whether or not the discount has a rate.
  const unassignableDiscount = t.slevy_dokladu.length > 0;
  // A row without a printed base or total could only be checked against a figure we compute ourselves.
  const incompleteRow = recap.some((row) => row.base === null || row.total === null);
  if (unassignableDiscount) report.skip('dph_po_sazbach');
  if (incompleteRow) report.skip('dph_radek');

  // Rows with the same rate collapse into the last one.
  const rows = new Map(recap.map((row) => [row.rate, row]));
  if (!incompleteRow) checkRecapRows(rows, report);
  checkRates(items, rows, unassignableDiscount, report);
};

/** `today` is the local date, `YYYY-MM-DD`. */
export const validate = (t: Transcript, today: string): ValidateResult => {
  const findings: Finding[] = [];
  const skipped = new Set<string>();
  const report: Report = {
    add: (check, text, severity = 'error') => findings.push({ check, text, severity }),
    skip: (check) => skipped.add(check),
  };

  t.necitelne_udaje.forEach((text) => report.add('necitelny_udaj', text));
  const parsed = parse(t, report);

  if (!isCzechCurrency(t.mena)) {
    report.add('cizi_mena', `Účtenka je v měně ${t.mena}, aplikace počítá jen v korunách.`);
  }
  checkTotal(parsed, report);
  checkDecimals(t, report);
  checkRounding(parsed, report);
  checkPayments(parsed, report);
  for (const item of parsed.items) {
    checkLinePrice(item, report);
    checkItemLabels(item, report);
  }
  checkDate(t.datum, today, report);
  checkVat(t, parsed, report);

  return { findings, skipped: [...skipped] };
};
