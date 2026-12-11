import { fromModel } from './transcript';
import type { Transcript } from './transcript';

const modelItem = (patch: Record<string, unknown> = {}) => ({
  poradi: 1,
  typ: 'zbozi',
  nazev: 'SAMPLE BREAD 500G',
  mnozstvi: '1',
  jednotka: 'KS',
  cena_za_jednotku: '30,00',
  cena: '30,00',
  slevy: [],
  ean: null,
  dph_sazba: 12,
  kategorie: 'Potraviny/Pecivo',
  ...patch,
});

const modelReceipt = (patch: Record<string, unknown> = {}) => ({
  je_uctenka: true,
  mena: 'CZK',
  obchod: { nazev: 'Sample Shop', ico: null, prodejna: '1', pokladna: null },
  datum: '2026-03-14',
  cas: '10:42',
  doklad: '1234567',
  celkem: '30,00',
  zaokrouhleni: '0,00',
  k_uhrade: '30,00',
  platce_dph: true,
  polozky: [modelItem()],
  slevy_dokladu: [],
  platby: [{ typ: 'karta', castka: '30,00', vraceno: '' }],
  dph_rekapitulace: [{ sazba: 12, zaklad: '26,79', dph: '3,21', celkem: '30,00' }],
  ...patch,
});

const asTranscript = (result: ReturnType<typeof fromModel>): Transcript => {
  if ('invalid' in result || 'notReceipt' in result) {
    throw new Error(`expected a transcript, got ${JSON.stringify(result)}`);
  }
  return result;
};

describe('fromModel', () => {
  it('turns a well-formed answer into a transcript', () => {
    const t = asTranscript(fromModel(modelReceipt()));
    expect(t.mena).toBe('CZK');
    expect(t.obchod).toEqual({ nazev: 'Sample Shop', ico: null, prodejna: '1', pokladna: null });
    expect(t.polozky[0]).toEqual({
      poradi: 1,
      typ: 'zbozi',
      nazev: 'SAMPLE BREAD 500G',
      mnozstvi: '1',
      jednotka: 'KS',
      cena_za_jednotku: '30,00',
      cena: '30,00',
      slevy: [],
      ean: null,
      dph_sazba: 12,
      kategorie: 'potraviny/pecivo',
      kategorie_neznama: null,
    });
    expect(t.dph_rekapitulace).toEqual([
      { sazba: 12, zaklad: '26,79', dph: '3,21', celkem: '30,00' },
    ]);
  });

  it('turns empty strings into null', () => {
    const t = asTranscript(fromModel(modelReceipt({ cas: '  ', zaokrouhleni: '' })));
    expect(t.cas).toBeNull();
    expect(t.zaokrouhleni).toBeNull();
    expect(t.platby[0].vraceno).toBeNull();
  });

  it('keeps null and missing recap distinct from an empty one', () => {
    expect(asTranscript(fromModel(modelReceipt({ dph_rekapitulace: null }))).dph_rekapitulace).toBeNull();
    const { dph_rekapitulace: _omitted, ...withoutRecap } = modelReceipt();
    expect(asTranscript(fromModel(withoutRecap)).dph_rekapitulace).toBeNull();
    expect(asTranscript(fromModel(modelReceipt({ dph_rekapitulace: [] }))).dph_rekapitulace).toEqual([]);
  });

  it('treats a missing je_uctenka as a receipt', () => {
    const { je_uctenka: _omitted, ...rest } = modelReceipt();
    expect('invalid' in fromModel(rest)).toBe(false);
  });

  it('recognises something that is not a receipt', () => {
    expect(fromModel({ je_uctenka: false, duvod: 'photo of a cat' })).toEqual({ notReceipt: true });
  });

  it('keeps an unknown category recognisable', () => {
    const t = asTranscript(fromModel(modelReceipt({ polozky: [modelItem({ kategorie: 'elektro' })] })));
    expect(t.polozky[0].kategorie).toBe('ostatni');
    expect(t.polozky[0].kategorie_neznama).toBe('elektro');
  });

  it('treats a missing category as unrecognised with empty original text', () => {
    const t = asTranscript(fromModel(modelReceipt({ polozky: [modelItem({ kategorie: null })] })));
    expect(t.polozky[0].kategorie).toBe('ostatni');
    expect(t.polozky[0].kategorie_neznama).toBe('');
  });

  it('accepts a JSON number as an amount and an integral VAT rate given as text', () => {
    const t = asTranscript(
      fromModel(modelReceipt({ celkem: 30.5, polozky: [modelItem({ dph_sazba: '12' })] })),
    );
    expect(t.celkem).toBe('30.5');
    expect(t.polozky[0].dph_sazba).toBe(12);
  });

  it('numbers items that come without a sequence number', () => {
    const t = asTranscript(
      fromModel(modelReceipt({ polozky: [modelItem({ poradi: undefined }), modelItem({ poradi: undefined })] })),
    );
    expect(t.polozky.map((p) => p.poradi)).toEqual([1, 2]);
  });
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'hello'],
    ['a number', 42],
    ['an array', []],
    ['an empty object', {}],
    ['items not an array', modelReceipt({ polozky: 'x' })],
    ['items missing', modelReceipt({ polozky: undefined })],
    ['an item that is a string', modelReceipt({ polozky: ['x'] })],
    ['an item that is null', modelReceipt({ polozky: [null] })],
  ])('returns invalid, not a throw, for %s', (_name, input) => {
    expect(fromModel(input)).toEqual({ invalid: expect.any(String) });
  });

  it('never throws, whatever it is given', () => {
    const hostile: unknown[] = [
      Object.create(null),
      { get polozky() { throw new Error('boom'); } },
      new Date(),
      Symbol('s'),
      () => 1,
      10n,
      [[]],
      { je_uctenka: 'false' },
      { polozky: [{ slevy: 'x' }] },
      { polozky: [{ nazev: 'a', typ: 'zbozi', slevy: [null] }] },
    ];
    for (const input of hostile) {
      expect(() => fromModel(input)).not.toThrow();
    }
  });
});

describe('fromModel: one odd field does not discard the receipt', () => {
  const issuesOf = (patch: Record<string, unknown>) => asTranscript(fromModel(modelReceipt(patch))).necitelne_udaje;
  const itemIssues = (patch: Record<string, unknown>) => issuesOf({ polozky: [modelItem(patch)] });

  it('a clean answer records nothing', () => {
    expect(issuesOf({})).toEqual([]);
  });

  it('an item without a name keeps the receipt, with a null name and a message', () => {
    const t = asTranscript(fromModel(modelReceipt({ polozky: [modelItem({ nazev: '  ' })] })));
    expect(t.polozky[0].nazev).toBeNull();
    expect(t.necitelne_udaje).toEqual(['Položka 1: chybí název.']);
  });

  it.each([
    ['an unknown type', { typ: 'dar' }],
    ['a missing type', { typ: undefined }],
    ['an empty type', { typ: '' }],
    ['a blank type', { typ: '  ' }],
    ['a type that is a number', { typ: 5 }],
  ])('%s becomes zbozi with a message', (_name, patch) => {
    const t = asTranscript(fromModel(modelReceipt({ polozky: [modelItem(patch)] })));
    expect(t.polozky[0].typ).toBe('zbozi');
    expect(t.necitelne_udaje).toHaveLength(1);
  });

  it.each([
    ['a fractional rate', 12.5],
    ['a negative rate', -12],
    ['a negative rate given as text', '-12'],
    ['a rate that is a word', 'dvanact'],
    ['a rate that is an object', {}],
  ])('%s becomes null with a message', (_name, rate) => {
    const t = asTranscript(fromModel(modelReceipt({ polozky: [modelItem({ dph_sazba: rate })] })));
    expect(t.polozky[0].dph_sazba).toBeNull();
    expect(t.necitelne_udaje).toHaveLength(1);
  });

  it.each([
    [12, 12],
    [12.0, 12],
    ['12', 12],
    ['12 %', 12],
    [' 21% ', 21],
    [0, 0],
  ])('rate %j is silently read as %j', (rate, expected) => {
    const t = asTranscript(fromModel(modelReceipt({ polozky: [modelItem({ dph_sazba: rate })] })));
    expect(t.polozky[0].dph_sazba).toBe(expected);
    expect(t.necitelne_udaje).toEqual([]);
  });

  it('a numeric EAN becomes text silently', () => {
    const t = asTranscript(fromModel(modelReceipt({ polozky: [modelItem({ ean: 8590000000008 })] })));
    expect(t.polozky[0].ean).toBe('8590000000008');
    expect(t.necitelne_udaje).toEqual([]);
  });

  it.each([
    ['a boolean amount', { celkem: true }, 'celkem'],
    ['an object amount', { celkem: { a: 1 } }, 'celkem'],
    ['an NaN amount', { celkem: Number.NaN }, 'celkem'],
    ['an infinite amount', { celkem: Number.POSITIVE_INFINITY }, 'celkem'],
    ['a date that is a number', { datum: 20260314 }, 'datum'],
    ['a currency that is a list', { mena: ['CZK'] }, 'mena'],
  ])('%s becomes null with a message', (_name, patch, field) => {
    const t = asTranscript(fromModel(modelReceipt(patch)));
    expect((t as Record<string, unknown>)[field]).toBeNull();
    expect(t.necitelne_udaje).toHaveLength(1);
  });

  it('a platce_dph that is not a boolean becomes null with a message', () => {
    const t = asTranscript(fromModel(modelReceipt({ platce_dph: 'ano' })));
    expect(t.platce_dph).toBeNull();
    expect(t.necitelne_udaje).toHaveLength(1);
  });

  it.each(['ano', 'false', 0, {}])('je_uctenka given as %j keeps the receipt, with a message', (value) => {
    expect(issuesOf({ je_uctenka: value })).toHaveLength(1);
  });

  it('a missing platce_dph is null without a message', () => {
    const { platce_dph: _omitted, ...rest } = modelReceipt();
    const t = asTranscript(fromModel(rest));
    expect(t.platce_dph).toBeNull();
    expect(t.necitelne_udaje).toEqual([]);
  });

  it('missing and duplicate sequence numbers are repaired with a message each', () => {
    const t = asTranscript(
      fromModel(
        modelReceipt({
          polozky: [modelItem({ poradi: 1 }), modelItem({ poradi: 1 }), modelItem({ poradi: undefined })],
        }),
      ),
    );
    expect(t.polozky.map((p) => p.poradi)).toEqual([1, 2, 3]);
    expect(t.necitelne_udaje).toHaveLength(2);
  });

  it.each([
    ['payments that are a string', { platby: 'karta' }],
    ['a payment that is a number', { platby: [1] }],
    ['receipt discounts that are an object', { slevy_dokladu: {} }],
    ['a recap that is an object', { dph_rekapitulace: {} }],
    ['a recap row without a rate', { dph_rekapitulace: [{ zaklad: '1' }] }],
    ['a store that is a string', { obchod: 'x' }],
    ['a discount of an item that is a string', { polozky: [modelItem({ slevy: ['x'] })] }],
  ])('%s keeps the receipt and records a message', (_name, patch) => {
    expect(issuesOf(patch).length).toBeGreaterThan(0);
  });

  it('an item with a text where a list belongs keeps the item', () => {
    expect(itemIssues({ slevy: 'x' })).toHaveLength(1);
  });
});

describe('fromModel: every field arrives where it belongs', () => {
  it('maps a fully filled answer, field by field, to the same values', () => {
    const answer = {
      je_uctenka: true,
      mena: 'CZK',
      obchod: { nazev: 'N1', ico: '11111111', prodejna: 'P1', pokladna: 'K1' },
      datum: '2026-03-14',
      cas: '10:42',
      doklad: 'D1',
      celkem: '101,01',
      zaokrouhleni: '0,02',
      k_uhrade: '103,03',
      platce_dph: false,
      polozky: [
        {
          poradi: 4,
          typ: 'zaloha',
          nazev: 'I1',
          mnozstvi: '5,5',
          jednotka: 'kg',
          cena_za_jednotku: '6,66',
          cena: '7,77',
          slevy: [{ nazev: 'S1', castka: '-1,11' }],
          ean: '8590000000008',
          dph_sazba: 21,
          kategorie: 'napoje/pivo',
        },
        {
          poradi: 9,
          typ: 'storno',
          nazev: 'I2',
          mnozstvi: '1',
          jednotka: null,
          cena_za_jednotku: '2,22',
          cena: '3,33',
          slevy: [],
          ean: null,
          dph_sazba: 0,
          kategorie: 'drogerie',
        },
      ],
      slevy_dokladu: [{ nazev: 'R1', castka: '-4,44', dph_sazba: 15 }],
      platby: [{ typ: 'hotovost', castka: '88,88', vraceno: '9,99' }],
      dph_rekapitulace: [{ sazba: 21, zaklad: '12,34', dph: '2,59', celkem: '14,93' }],
    };
    expect(asTranscript(fromModel(answer))).toEqual({
      mena: 'CZK',
      obchod: { nazev: 'N1', ico: '11111111', prodejna: 'P1', pokladna: 'K1' },
      datum: '2026-03-14',
      cas: '10:42',
      doklad: 'D1',
      celkem: '101,01',
      zaokrouhleni: '0,02',
      k_uhrade: '103,03',
      platce_dph: false,
      polozky: [
        {
          poradi: 4,
          typ: 'zaloha',
          nazev: 'I1',
          mnozstvi: '5,5',
          jednotka: 'kg',
          cena_za_jednotku: '6,66',
          cena: '7,77',
          slevy: [{ nazev: 'S1', castka: '-1,11' }],
          ean: '8590000000008',
          dph_sazba: 21,
          kategorie: 'napoje/pivo',
          kategorie_neznama: null,
        },
        {
          poradi: 9,
          typ: 'storno',
          nazev: 'I2',
          mnozstvi: '1',
          jednotka: null,
          cena_za_jednotku: '2,22',
          cena: '3,33',
          slevy: [],
          ean: null,
          dph_sazba: 0,
          kategorie: 'drogerie',
          kategorie_neznama: null,
        },
      ],
      slevy_dokladu: [{ nazev: 'R1', castka: '-4,44', dph_sazba: 15 }],
      platby: [{ typ: 'hotovost', castka: '88,88', vraceno: '9,99' }],
      dph_rekapitulace: [{ sazba: 21, zaklad: '12,34', dph: '2,59', celkem: '14,93' }],
      necitelne_udaje: [],
    });
  });
});
