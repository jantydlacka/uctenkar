import type { Transcript, TranscriptItem } from './transcript';

export const TODAY = '2026-12-11';

export const makeItem = (patch: Partial<TranscriptItem> = {}): TranscriptItem => ({
  poradi: 1,
  typ: 'zbozi',
  nazev: 'SAMPLE BREAD 500G',
  mnozstvi: '1',
  jednotka: 'KS',
  cena_za_jednotku: '30.00',
  cena: '30.00',
  slevy: [],
  ean: '8590000000008',
  dph_sazba: 12,
  kategorie: 'potraviny/pecivo',
  kategorie_neznama: null,
  ...patch,
});

// One item at 12 % VAT, paid by card; consistent in every check.
export const makeReceipt = (patch: Partial<Transcript> = {}): Transcript => ({
  mena: 'CZK',
  obchod: { nazev: 'Sample Shop', ico: null, prodejna: '1', pokladna: '2' },
  datum: '2026-03-14',
  cas: '10:42',
  doklad: '1234567',
  celkem: '30.00',
  zaokrouhleni: '0.00',
  k_uhrade: '30.00',
  platce_dph: true,
  polozky: [makeItem()],
  slevy_dokladu: [],
  platby: [{ typ: 'karta', castka: '30.00', vraceno: '0.00' }],
  dph_rekapitulace: [{ sazba: 12, zaklad: '26.79', dph: '3.21', celkem: '30.00' }],
  necitelne_udaje: [],
  ...patch,
});

export const makeNonPayerReceipt = (): Transcript =>
  makeReceipt({
    platce_dph: false,
    dph_rekapitulace: null,
    polozky: [makeItem({ dph_sazba: null })],
  });
