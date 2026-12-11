import { makeItem, makeReceipt } from '../core/testReceipt';
import { openTestDb } from '../data/test-db';
import { addPhoto, claimNext, createDraft, finishDraft, saveTranscript } from '../data/receipts';
import type { ReceiptDetail } from '../data/receipts';
import { allowedActions, deletionText, discountLines, itemLines, loadDetail, retryQuestion, vatLines } from './detail';

const makeDetail = (patch: Partial<ReceiptDetail> = {}): ReceiptDetail => ({
  id: 'a',
  status: 'done',
  takenAt: '2026-03-20T12:00:00',
  date: '2026-03-14',
  shop: 'Sample Shop',
  currency: 'CZK',
  totalHalere: 3000,
  documentDiscountHalere: 0,
  error: null,
  duplicateOf: null,
  attempts: 0,
  transcript: makeReceipt(),
  findings: [],
  skipped: [],
  items: [{ type: 'zbozi', name: 'BREAD', quantity: '1', halere: 3000, category: 'potraviny/pecivo' }],
  files: ['1.jpg'],
  ...patch,
});

describe('allowedActions', () => {
  it.each<[string, Partial<ReceiptDetail>, string[]]>([
    ['draft', { status: 'draft', totalHalere: null }, ['delete']],
    ['pending', { status: 'pending', totalHalere: null }, ['delete']],
    ['pending again', { status: 'pending' }, ['delete']],
    ['processing', { status: 'processing', totalHalere: null }, ['delete']],
    ['done', { status: 'done' }, ['retry', 'delete']],
    ['review, counted', { status: 'review' }, ['confirm', 'retry', 'delete']],
    ['review without a total', { status: 'review', totalHalere: null }, ['retry', 'delete']],
    ['review in a foreign currency', { status: 'review', currency: 'EUR' }, ['retry', 'delete']],
    ['review of a duplicate', { status: 'review', duplicateOf: 'b' }, ['notDuplicate', 'delete']],
    ['done duplicate', { status: 'done', duplicateOf: 'b' }, ['notDuplicate', 'delete']],
    ['error', { status: 'error', totalHalere: null }, ['retry', 'delete']],
  ])('%s', (_, patch, expected) => {
    expect(allowedActions(makeDetail(patch))).toEqual(expected);
  });
});

describe('retryQuestion', () => {
  const AGAIN = {
    title: 'Přepsat účtenku znovu?',
    message: 'Účtenka se znovu odešle k přepisu a přepis se znovu zaplatí z vašeho účtu.',
    confirm: 'Odeslat znovu',
  };
  const MAYBE = {
    title: 'Zkusit účtenku znovu?',
    message: 'Pokud to půjde, účtenka se odešle k přepisu a odeslání se zaplatí z vašeho účtu.',
    confirm: 'Odeslat',
  };
  it.each<[string, Partial<ReceiptDetail>, typeof AGAIN | null]>([
    ['done', { status: 'done' }, AGAIN],
    ['review', { status: 'review' }, AGAIN],
    ['review with a transcript that cannot be read', { status: 'review', transcript: null }, AGAIN],
    ['error with a transcript', { status: 'error' }, AGAIN],
    ['error, never sent', { status: 'error', transcript: null }, null],
    ['error after attempts', { status: 'error', transcript: null, attempts: 2 }, MAYBE],
    ['error with a message', { status: 'error', transcript: null, error: 'Fotku účtenky nejde přečíst.' }, MAYBE],
  ])('%s', (_, patch, expected) => {
    expect(retryQuestion(makeDetail(patch))).toEqual(expected);
  });
});

describe('deletionText', () => {
  const PERMANENT = 'Účtenka i její fotky se smažou natrvalo.';
  it.each<[ReceiptDetail['status'], string]>([
    ['draft', PERMANENT],
    ['pending', PERMANENT],
    ['processing', `${PERMANENT} Přepis už možná probíhá a zaplatí se.`],
    ['done', PERMANENT],
    ['review', PERMANENT],
    ['error', PERMANENT],
  ])('%s', (status, text) => {
    expect(deletionText(makeDetail({ status }))).toBe(text);
  });
});

describe('itemLines', () => {
  const line = (item: Partial<ReceiptDetail['items'][0]>, source = makeItem()) =>
    itemLines(
      makeDetail({
        items: [{ type: 'zbozi', name: 'BREAD', quantity: '1', halere: 3000, category: 'potraviny/pecivo', ...item }],
        transcript: makeReceipt({ polozky: [source] }),
      }),
    )[0];

  it('one piece has only its price and category', () => {
    expect(line({})).toEqual({ name: 'BREAD', amount: '30,00 Kč', note: 'Pečivo' });
  });

  it('shows the quantity with the price per unit', () => {
    const source = makeItem({ mnozstvi: '0.756', jednotka: 'KG', cena_za_jednotku: '39.90' });
    expect(line({ quantity: '0.756' }, source).note).toBe('0,756 kg × 39,90 Kč · Pečivo');
  });

  it('shows the discounts and the price before them', () => {
    const source = makeItem({ cena: '40.00', slevy: [{ nazev: 'ACTION', castka: '-10.00' }] });
    expect(line({}, source).note).toBe('před slevou 40,00 Kč · sleva −10,00 Kč · Pečivo');
  });

  it('says what could not be read', () => {
    const source = makeItem({ cena: null, slevy: [{ nazev: null, castka: null }] });
    expect(line({ name: null, halere: null }, source)).toEqual({
      name: 'Položka bez názvu',
      amount: 'nečitelné',
      note: 'sleva nečitelná · Pečivo',
    });
  });

  it('does not depend on the transcript', () => {
    const detail = makeDetail({ transcript: null });
    expect(itemLines(detail)).toEqual([{ name: 'BREAD', amount: '30,00 Kč', note: 'Pečivo' }]);
    expect(discountLines(detail)).toEqual([]);
    expect(vatLines(detail)).toEqual([]);
  });

  it('keeps a foreign currency', () => {
    expect(itemLines(makeDetail({ currency: 'EUR' }))[0].amount).toBe('30,00 EUR');
  });
});

it('discountLines names the discounts on the whole receipt', () => {
  const slevy = [
    { nazev: 'CLUB', castka: '-5.00', dph_sazba: null },
    { nazev: null, castka: null, dph_sazba: null },
  ];
  expect(discountLines(makeDetail({ transcript: makeReceipt({ slevy_dokladu: slevy }) }))).toEqual([
    { name: 'CLUB', amount: '−5,00 Kč' },
    { name: 'Sleva na doklad', amount: 'nečitelné' },
  ]);
});

describe('vatLines', () => {
  it('names the rates', () => {
    expect(vatLines(makeDetail())).toEqual([{ name: 'DPH 12 %', amount: '3,21 Kč' }]);
  });

  it('is empty without VAT on the paper', () => {
    expect(vatLines(makeDetail({ transcript: makeReceipt({ dph_rekapitulace: null }) }))).toEqual([]);
    const unread = [{ sazba: null, zaklad: null, dph: null, celkem: null }];
    expect(vatLines(makeDetail({ transcript: makeReceipt({ dph_rekapitulace: unread }) }))).toEqual([]);
  });
});

describe('loadDetail', () => {
  const add = async (db: Awaited<ReturnType<typeof openTestDb>>, id: string) => {
    await createDraft(db, id, '2026-03-20T12:00:00');
    await addPhoto(db, id, `${id}.jpg`);
    await finishDraft(db, id);
    await claimNext(db, []);
    await saveTranscript(db, id, makeReceipt(), { findings: [], skipped: [] });
  };

  it('brings the original of a duplicate', async () => {
    const db = await openTestDb();
    await add(db, 'a');
    await add(db, 'b');
    expect((await loadDetail(db, 'a'))?.original).toBeNull();
    expect((await loadDetail(db, 'b'))?.original).toMatchObject({ id: 'a' });
  });

  it('offers no link when the original is gone', async () => {
    const db = await openTestDb();
    await add(db, 'a');
    await db.run("UPDATE receipt SET duplicate_of = 'gone'");
    expect((await loadDetail(db, 'a'))?.original).toBeNull();
  });

  it('of a deleted receipt is null', async () => {
    expect(await loadDetail(await openTestDb(), 'gone')).toBeNull();
  });
});
