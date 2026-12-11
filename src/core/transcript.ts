import { normalizeCategory } from './categories';

// Field names follow the archive format so records can be imported.
// Amounts are text as printed (comma or dot); blank means "not on the receipt" = null.

export type ItemType = 'zbozi' | 'zaloha' | 'sleva' | 'storno';

export type TranscriptItem = {
  poradi: number;
  typ: ItemType;
  nazev: string | null;
  mnozstvi: string | null;
  jednotka: string | null;
  cena_za_jednotku: string | null;
  cena: string | null;
  slevy: { nazev: string | null; castka: string | null }[];
  ean: string | null;
  dph_sazba: number | null;
  /** Always a known category; an unrecognised one becomes `ostatni`. */
  kategorie: string;
  /** What the model wrote when it was not a known category ('' = none given); otherwise null. */
  kategorie_neznama: string | null;
};

export type Transcript = {
  mena: string | null;
  obchod: {
    nazev: string | null;
    ico: string | null;
    prodejna: string | null;
    pokladna: string | null;
  };
  datum: string | null;
  cas: string | null;
  doklad: string | null;
  celkem: string | null;
  zaokrouhleni: string | null;
  k_uhrade: string | null;
  platce_dph: boolean | null;
  polozky: TranscriptItem[];
  slevy_dokladu: { nazev: string | null; castka: string | null; dph_sazba: number | null }[];
  platby: { typ: string | null; castka: string | null; vraceno: string | null }[];
  /** null = no recap on the paper; [] = there is one but it was not transcribed. */
  dph_rekapitulace:
    | { sazba: number | null; zaklad: string | null; dph: string | null; celkem: string | null }[]
    | null;
  /** Czech messages for details that could not be taken over; `validate` turns each into a finding. */
  necitelne_udaje: string[];
};

const ITEM_TYPES: readonly string[] = ['zbozi', 'zaloha', 'sleva', 'storno'];

class InvalidAnswer extends Error {}

const fail = (message: string): never => {
  throw new InvalidAnswer(message);
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

// Reads fields leniently: an odd value becomes null (or a safe default) and a message is recorded.
const createReader = (issues: string[]) => {
  const note = (where: string, what: string) => issues.push(`${where}: ${what}`);

  const object = (value: unknown, where: string): Record<string, unknown> => {
    if (value === undefined || value === null) return {};
    if (isObject(value)) return value;
    note(where, 'očekáván objekt.');
    return {};
  };

  const list = (value: unknown, where: string): unknown[] => {
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    note(where, 'očekáván seznam.');
    return [];
  };

  const objects = (value: unknown, where: string): Record<string, unknown>[] =>
    list(value, where).flatMap((element) => {
      if (isObject(element)) return [element];
      note(where, 'prvek není objekt, vynechán.');
      return [];
    });

  const text = (value: unknown, where: string): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') {
      note(where, 'očekáván text.');
      return null;
    }
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  };

  const flag = (value: unknown, where: string): boolean | null => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'boolean') return value;
    note(where, 'očekáván údaj ano/ne.');
    return null;
  };

  // A JSON number is taken as its literal digits; it never becomes a float amount.
  const amount = (value: unknown, where: string): string | null => {
    if (typeof value === 'number') {
      if (Number.isFinite(value)) return String(value);
      note(where, 'částka není číslo.');
      return null;
    }
    return text(value, where);
  };

  const rate = (value: unknown, where: string): number | null => {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
    const match = typeof value === 'string' ? /^\s*(\d{1,3})\s*%?\s*$/.exec(value) : null;
    if (match) return Number(match[1]);
    note(where, 'sazba DPH musí být celé číslo.');
    return null;
  };

  const requiredRate = (value: unknown, where: string): number | null => {
    const parsed = rate(value, where);
    if (parsed === null && (value === undefined || value === null)) note(where, 'chybí sazba.');
    return parsed;
  };

  const ean = (value: unknown, where: string): string | null =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0
      ? String(value)
      : text(value, where);

  return { note, object, list, objects, text, flag, amount, rate, requiredRate, ean };
};

const readItem = (
  item: Record<string, unknown>,
  index: number,
  usedNumbers: Set<number>,
  read: ReturnType<typeof createReader>,
): TranscriptItem => {
  const where = `Položka ${index + 1}`;
  const nazev = read.text(item.nazev, `${where}, název`);
  if (nazev === null && isBlank(item.nazev)) read.note(where, 'chybí název.');

  const rawType = read.text(item.typ, `${where}, typ`)?.toLowerCase() ?? null;
  const typ = ITEM_TYPES.includes(rawType ?? '') ? (rawType as ItemType) : 'zbozi';
  if (rawType === null ? isBlank(item.typ) : typ !== rawType) {
    read.note(where, rawType === null ? 'chybí typ, bráno jako zboží.' : `neznámý typ „${rawType}“, bráno jako zboží.`);
  }

  let poradi = item.poradi;
  if (typeof poradi !== 'number' || !Number.isInteger(poradi) || poradi < 1 || usedNumbers.has(poradi)) {
    let candidate = index + 1;
    while (usedNumbers.has(candidate)) candidate += 1;
    poradi = candidate;
    read.note(where, 'chybí nebo se opakuje pořadové číslo.');
  }
  usedNumbers.add(poradi as number);

  const rawCategory = read.text(item.kategorie, `${where}, kategorie`) ?? '';
  const { category, known } = normalizeCategory(rawCategory);

  return {
    poradi: poradi as number,
    typ,
    nazev,
    mnozstvi: read.amount(item.mnozstvi, `${where}, množství`),
    jednotka: read.text(item.jednotka, `${where}, jednotka`),
    cena_za_jednotku: read.amount(item.cena_za_jednotku, `${where}, cena za jednotku`),
    cena: read.amount(item.cena, `${where}, cena`),
    slevy: read.objects(item.slevy, `${where}, slevy`).map((discount) => ({
      nazev: read.text(discount.nazev, `${where}, sleva`),
      castka: read.amount(discount.castka, `${where}, sleva`),
    })),
    ean: read.ean(item.ean, `${where}, EAN`),
    dph_sazba: read.rate(item.dph_sazba, where),
    kategorie: category,
    kategorie_neznama: known ? null : rawCategory,
  };
};

const readTranscript = (json: unknown): Transcript | { notReceipt: true } => {
  if (!isObject(json)) return fail('Odpověď není objekt.');
  if (json.je_uctenka === false) return { notReceipt: true };
  if (!Array.isArray(json.polozky)) return fail('Chybí seznam položek.');
  if (!json.polozky.every(isObject)) return fail('Položka účtenky není objekt.');

  const issues: string[] = [];
  const read = createReader(issues);
  const shop = read.object(json.obchod, 'Obchod');
  const usedNumbers = new Set<number>();
  const items = (json.polozky as Record<string, unknown>[]).map((item, index) =>
    readItem(item, index, usedNumbers, read),
  );

  read.flag(json.je_uctenka, 'Je to účtenka');

  return {
    mena: read.text(json.mena, 'Měna'),
    obchod: {
      nazev: read.text(shop.nazev, 'Obchod, název'),
      ico: read.text(shop.ico, 'Obchod, IČO'),
      prodejna: read.text(shop.prodejna, 'Obchod, prodejna'),
      pokladna: read.text(shop.pokladna, 'Obchod, pokladna'),
    },
    datum: read.text(json.datum, 'Datum'),
    cas: read.text(json.cas, 'Čas'),
    doklad: read.text(json.doklad, 'Doklad'),
    celkem: read.amount(json.celkem, 'Celkem'),
    zaokrouhleni: read.amount(json.zaokrouhleni, 'Zaokrouhlení'),
    k_uhrade: read.amount(json.k_uhrade, 'K úhradě'),
    platce_dph: read.flag(json.platce_dph, 'Plátce DPH'),
    polozky: items,
    slevy_dokladu: read.objects(json.slevy_dokladu, 'Slevy dokladu').map((discount) => ({
      nazev: read.text(discount.nazev, 'Sleva dokladu'),
      castka: read.amount(discount.castka, 'Sleva dokladu'),
      dph_sazba: read.rate(discount.dph_sazba, 'Sleva dokladu'),
    })),
    platby: read.objects(json.platby, 'Platby').map((payment) => ({
      typ: read.text(payment.typ, 'Platba, typ')?.toLowerCase() ?? null,
      castka: read.amount(payment.castka, 'Platba'),
      vraceno: read.amount(payment.vraceno, 'Platba, vráceno'),
    })),
    dph_rekapitulace:
      json.dph_rekapitulace === undefined || json.dph_rekapitulace === null
        ? null
        : read.objects(json.dph_rekapitulace, 'Rekapitulace DPH').map((row) => ({
            sazba: read.requiredRate(row.sazba, 'Rekapitulace DPH, sazba'),
            zaklad: read.amount(row.zaklad, 'Rekapitulace DPH, základ'),
            dph: read.amount(row.dph, 'Rekapitulace DPH, DPH'),
            celkem: read.amount(row.celkem, 'Rekapitulace DPH, celkem'),
          })),
    necitelne_udaje: issues,
  };
};

/** Takes whatever the model returned. Never throws: only an unusable shape comes back as `invalid`. */
export const fromModel = (json: unknown): Transcript | { notReceipt: true } | { invalid: string } => {
  try {
    return readTranscript(json);
  } catch (error) {
    return {
      invalid: error instanceof InvalidAnswer ? error.message : 'Odpověď se nepodařilo zpracovat.',
    };
  }
};
