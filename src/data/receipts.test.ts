import { fromModel } from '../core/transcript';
import type { Transcript } from '../core/transcript';
import { makeItem, makeReceipt, TODAY } from '../core/testReceipt';
import { validate } from '../core/validate';
import type { Db } from './db';
import {
  addPhoto,
  claimNext,
  confirmReview,
  countPending,
  createDraft,
  deleteReceipt,
  finishDraft,
  getReceipt,
  listDrafts,
  listMonths,
  monthOverview,
  notDuplicate,
  replacePhoto,
  requestRetry,
  resetInterrupted,
  saveFailure,
  saveTranscript,
  WrongStateError,
} from './receipts';
import { openTestDb } from './test-db';

const MONTH = '2026-03';
const TAKEN = '2026-03-20T12:00:00';

let db: Db;
beforeEach(async () => {
  db = await openTestDb();
});

const addPending = async (id: string, takenAt = TAKEN) => {
  await createDraft(db, id, takenAt);
  await addPhoto(db, id, `${id}.jpg`);
  await finishDraft(db, id);
};

const addProcessing = async (id: string, takenAt = TAKEN) => {
  await addPending(id, takenAt);
  expect((await claimNext(db, []))?.id).toBe(id);
};

const save = (id: string, t: Transcript) => saveTranscript(db, id, t, validate(t, TODAY));

const addSaved = async (id: string, patch: Partial<Transcript> = {}, takenAt = TAKEN) => {
  await addProcessing(id, takenAt);
  return save(id, makeReceipt(patch));
};

const retry = async (id: string) => {
  await requestRetry(db, id);
  expect((await claimNext(db, []))?.id).toBe(id);
};

const receipt = async (id: string) => {
  const found = await getReceipt(db, id);
  if (!found) throw new Error(`no receipt ${id}`);
  return found;
};

const overview = (month = MONTH) => monthOverview(db, month);

/** A receipt that shares no duplicate key with the others. */
const other = (n: number): Partial<Transcript> => ({ doklad: `other-${n}`, cas: `1${n}:00` });

const snapshot = async () => ({
  receipts: await db.all('SELECT * FROM receipt ORDER BY seq'),
  photos: await db.all('SELECT * FROM photo'),
  items: await db.all('SELECT * FROM item'),
});

const expectRefused = async (action: () => Promise<unknown>) => {
  const before = await snapshot();
  await expect(action()).rejects.toThrow(WrongStateError);
  expect(await snapshot()).toEqual(before);
};

describe('drafts', () => {
  it('photos keep their order and the draft waits to be finished', async () => {
    await createDraft(db, 'a', TAKEN);
    await addPhoto(db, 'a', 'z.jpg');
    await addPhoto(db, 'a', 'b.jpg');
    expect(await listDrafts(db)).toEqual([{ id: 'a', takenAt: TAKEN, files: ['z.jpg', 'b.jpg'] }]);
    expect(await claimNext(db, [])).toBeNull();

    await finishDraft(db, 'a');
    expect(await listDrafts(db)).toEqual([]);
    expect(await claimNext(db, [])).toEqual({ id: 'a', files: ['z.jpg', 'b.jpg'] });
  });

  it('two photos added at once both stay', async () => {
    await createDraft(db, 'a', TAKEN);
    await Promise.all([addPhoto(db, 'a', '1.jpg'), addPhoto(db, 'a', '2.jpg')]);
    expect((await receipt('a')).files).toEqual(['1.jpg', '2.jpg']);
  });

  it('a draft is in neither the overview nor the months', async () => {
    await createDraft(db, 'a', TAKEN);
    expect(await overview()).toMatchObject({ unprocessed: 0, receipts: [] });
    expect(await listMonths(db)).toEqual([]);
  });

  it('finishDraft refuses a draft without photos, a finished one and an unknown one', async () => {
    await createDraft(db, 'a', TAKEN);
    await expectRefused(() => finishDraft(db, 'a'));
    await addPhoto(db, 'a', 'a.jpg');
    await finishDraft(db, 'a');
    await expectRefused(() => finishDraft(db, 'a'));
    await expectRefused(() => finishDraft(db, 'nobody'));
  });

  it('finishDraft does not count photos of another receipt', async () => {
    await addPending('a');
    await createDraft(db, 'b', TAKEN);
    await expectRefused(() => finishDraft(db, 'b'));
  });

  it('a photo is added only to a draft', async () => {
    await addPending('a');
    await expectRefused(() => addPhoto(db, 'a', 'late.jpg'));
    await expectRefused(() => addPhoto(db, 'nobody', 'x.jpg'));
  });
});

describe('claimNext', () => {
  it('returns a receipt once', async () => {
    await addPending('a');
    const claims = await Promise.all([claimNext(db, []), claimNext(db, [])]);
    expect(claims).toEqual([{ id: 'a', files: ['a.jpg'] }, null]);
    expect((await receipt('a')).status).toBe('processing');
  });

  it('gives two receipts to two calls at once', async () => {
    await addPending('a');
    await addPending('b');
    const claims = await Promise.all([claimNext(db, []), claimNext(db, [])]);
    expect(claims.map((c) => c?.id).sort()).toEqual(['a', 'b']);
  });

  it('takes the fewest attempts first, then the oldest photo', async () => {
    await addPending('failed', '2026-03-01T00:00:00');
    await claimNext(db, []);
    await saveFailure(db, 'failed', 'timeout', 'retry');
    await addPending('newer', '2026-03-03T00:00:00');
    await addPending('older', '2026-03-02T00:00:00');
    const ids = [];
    for (let i = 0; i < 3; i += 1) ids.push((await claimNext(db, []))?.id);
    expect(ids).toEqual(['older', 'newer', 'failed']);
  });

  it('takes the first inserted of two photos taken at the same time', async () => {
    await addPending('z');
    await addPending('a');
    expect((await claimNext(db, []))?.id).toBe('z');
  });

  it('leaves out the skipped ones', async () => {
    await addPending('a');
    await addPending('b');
    await addPending('c');
    expect((await claimNext(db, ['a', 'b']))?.id).toBe('c');
    expect(await claimNext(db, ['a', 'b'])).toBeNull();
  });
});

describe('totals', () => {
  it('review counts by printed total', async () => {
    expect(await addSaved('a', { celkem: '100.00' })).toBe('review');
    expect(await overview()).toMatchObject({ total: 10000, review: 1, unprocessed: 0 });
  });

  it('review without total is unprocessed, not zero', async () => {
    await addSaved('a', { celkem: null });
    expect(await overview()).toMatchObject({ total: 0, review: 1, unprocessed: 1, categories: [], unassigned: 0 });
  });

  it('an unreadable total is unprocessed too', async () => {
    await addSaved('a', { celkem: '3?.00' });
    expect(await overview()).toMatchObject({ total: 0, unprocessed: 1 });
    expect((await receipt('a')).totalHalere).toBeNull();
  });

  it('duplicate is not counted', async () => {
    await addSaved('a');
    await addSaved('b');
    expect(await overview()).toMatchObject({
      total: 3000,
      duplicates: 1,
      unprocessed: 0,
      categories: [{ category: 'potraviny/pecivo', halere: 3000 }],
    });
    expect((await receipt('b')).duplicateOf).toBe('a');
  });

  it('a zero total is unprocessed', async () => {
    await addSaved('a', { celkem: '0.00' });
    expect(await overview()).toMatchObject({ total: 0, unprocessed: 1, categories: [] });
  });

  it('a duplicate to review is only a duplicate', async () => {
    await addSaved('a', { celkem: '99.00' });
    await addSaved('b', { celkem: '99.00' });
    expect((await receipt('b')).status).toBe('review');
    expect(await overview()).toMatchObject({ review: 1, duplicates: 1 });
  });

  it('discounts of receipts outside the total are left out', async () => {
    const slevy_dokladu = [{ nazev: 'COUPON', castka: '-5.00', dph_sazba: null }];
    await addSaved('a', { celkem: '25.00', slevy_dokladu });
    await addSaved('b', { celkem: '25.00', slevy_dokladu });
    await addSaved('c', { ...other(1), mena: 'EUR', slevy_dokladu });
    expect(await overview()).toMatchObject({ total: 2500, documentDiscounts: -500, unassigned: 0 });
  });

  it('an unreadable discount on the receipt shows up in unassigned', async () => {
    await addSaved('a', {
      celkem: '20.00',
      slevy_dokladu: [
        { nazev: 'COUPON', castka: '-5.00', dph_sazba: null },
        { nazev: 'COUPON', castka: '-?', dph_sazba: null },
      ],
    });
    expect(await overview()).toMatchObject({ total: 2000, documentDiscounts: -500, unassigned: -500 });
  });

  it('foreign currency is not counted', async () => {
    await addSaved('a', { mena: 'EUR' });
    expect(await overview()).toMatchObject({ total: 0, unprocessed: 1, categories: [] });
  });

  it('pending retry of a done receipt still counts', async () => {
    await addSaved('a');
    await requestRetry(db, 'a');
    expect(await overview()).toMatchObject({ total: 3000, unprocessed: 0 });
    await claimNext(db, []);
    expect(await overview()).toMatchObject({ total: 3000, unprocessed: 0 });
  });

  it('a waiting and a failed receipt are unprocessed', async () => {
    await addProcessing('a');
    await saveFailure(db, 'a', 'refused', 'permanent');
    await addPending('b');
    expect(await overview()).toMatchObject({ total: 0, unprocessed: 2 });
  });

  it('categories + discounts + unassigned equals total', async () => {
    await addSaved('a', { celkem: '100.00', polozky: [makeItem({ cena: '90.00' })] });
    expect(await overview()).toMatchObject({ total: 10000, documentDiscounts: 0, unassigned: 1000 });

    await addSaved('b', {
      ...other(1),
      celkem: '57.00',
      polozky: [
        makeItem({ cena: '50.00', slevy: [{ nazev: 'OFF', castka: '-5.00' }], kategorie: 'drogerie', nazev: 'SOAP' }),
        makeItem({ poradi: 2, cena: '25.00', nazev: 'BROOM', kategorie: 'domacnost' }),
        makeItem({ poradi: 3, typ: 'storno', cena: '-3.00', nazev: 'RETURN', kategorie: 'domacnost' }),
      ],
      slevy_dokladu: [{ nazev: 'COUPON', castka: '-10.00', dph_sazba: null }],
    });
    const o = await overview();
    expect(o).toMatchObject({
      total: 15700,
      documentDiscounts: -1000,
      unassigned: 1000,
      categories: [
        { category: 'potraviny/pecivo', halere: 9000 },
        { category: 'drogerie', halere: 4500 },
        { category: 'domacnost', halere: 2200 },
      ],
    });
    const categories = o.categories.reduce((sum, c) => sum + c.halere, 0);
    expect(categories + o.documentDiscounts + o.unassigned).toBe(o.total);
  });

  it.each<[string, Partial<Transcript>]>([
    ['an unreadable price', { polozky: [makeItem({ cena: '3?.00' })] }],
    ['a missing price', { polozky: [makeItem({ cena: null })] }],
    ['an unreadable line discount', { polozky: [makeItem({ slevy: [{ nazev: null, castka: '?' }] })] }],
  ])('an item with %s shows up in unassigned', async (_name, patch) => {
    await addSaved('a', patch);
    expect(await overview()).toMatchObject({ total: 3000, categories: [], unassigned: 3000 });
  });

  it('cash rounding plays no part', async () => {
    await addSaved('a', { celkem: '29.90', zaokrouhleni: '0.10', polozky: [makeItem({ cena: '29.90' })] });
    expect(await overview()).toMatchObject({ total: 2990, unassigned: 0 });
  });

  it('a corrupt stored transcript does not take down the overview, other saves or the detail', async () => {
    await addSaved('a');
    await db.run("UPDATE receipt SET transcript = '{', findings = '{'");
    await addSaved('b', other(1));
    expect(await overview()).toMatchObject({ total: 6000 });
    expect(await receipt('a')).toMatchObject({
      transcript: null,
      findings: [],
      error: 'Uložený přepis nejde přečíst.',
    });
  });
});

describe('months', () => {
  it('month comes from the receipt date, else from the photo date', async () => {
    await addSaved('a', { datum: '2026-01-31' });
    await addSaved('b', { ...other(1), datum: null }, '2026-02-01T00:10:00');
    await addPending('c', '2025-12-31T23:59:00');
    expect(await listMonths(db)).toEqual(['2026-02', '2026-01', '2025-12']);
    expect((await overview('2026-01')).receipts.map((r) => r.id)).toEqual(['a']);
    expect((await overview('2026-02')).receipts.map((r) => r.id)).toEqual(['b']);
    expect((await overview('2025-12')).unprocessed).toBe(1);
    expect((await overview('2026-03')).receipts).toEqual([]);
  });

  it.each(['2062-03-14', '2009-03-14', '14. 3. 2026', '2026-13-01', '2026-0?-14'])(
    'a receipt dated %s belongs to the month of the photo',
    async (datum) => {
      await addSaved('a', { datum }, '2026-05-02T08:00:00');
      expect(await listMonths(db)).toEqual(['2026-05']);
      const saved = await receipt('a');
      expect(saved.date).toBeNull();
      expect(saved.transcript?.datum).toBe(datum);
    },
  );

  it.each([
    ['2062-03-14', '2026-03-14'],
    ['2026-03-14', '2062-03-14'],
    ['2062-03-14', '2062-03-14'],
  ])('one receipt read once as %s and once as %s counts once', async (first, second) => {
    await addSaved('a', { datum: first });
    await addSaved('b', { datum: second });
    expect(await overview()).toMatchObject({ total: 3000, duplicates: 1 });
  });

  it('a retake with the right date moves the purchase to its own month', async () => {
    const photographed = '2026-03-01T09:00:00';
    await addSaved('misread', { datum: '2062-02-28' }, photographed);
    await addSaved('retake', { datum: '2026-02-28' }, photographed);
    expect((await overview('2026-02')).total).toBe(3000);
    expect((await overview('2026-03')).total).toBe(0);
    expect((await receipt('misread')).duplicateOf).toBe('retake');
  });

  it('an undated receipt does not take one of two purchases out of the total', async () => {
    await addSaved('a', { datum: '2026-03-01', cas: null });
    await addSaved('b', { datum: null, cas: null });
    await addSaved('c', { datum: '2026-03-08', cas: null });
    expect(await overview()).toMatchObject({ total: 6000, duplicates: 1 });
    expect((await receipt('b')).duplicateOf).toBe('a');
  });

  it('receipts go from the newest', async () => {
    await addSaved('a', { ...other(1), datum: '2026-03-01' });
    await addSaved('b', { ...other(2), datum: '2026-03-05' });
    await addSaved('c', { ...other(3), datum: null }, '2026-03-03T10:00:00');
    await addSaved('d', { ...other(4), datum: '2026-03-01' });
    expect((await overview()).receipts.map((r) => r.id)).toEqual(['b', 'c', 'd', 'a']);
  });
});

describe('duplicates', () => {
  it('notDuplicate is remembered after retry', async () => {
    await addSaved('a');
    await addSaved('b');
    await notDuplicate(db, 'b');
    expect((await overview()).total).toBe(6000);
    await retry('b');
    await save('b', makeReceipt());
    expect(await overview()).toMatchObject({ total: 6000, duplicates: 0 });
  });

  it('deleting the original counts the duplicate again', async () => {
    await addSaved('a');
    await addSaved('b');
    await deleteReceipt(db, 'a');
    expect(await overview()).toMatchObject({ total: 3000, duplicates: 0 });
  });

  it('deleting one of three keeps exactly one counted', async () => {
    for (const id of ['a', 'b', 'c']) await addSaved(id);
    await deleteReceipt(db, 'a');
    expect(await overview()).toMatchObject({ total: 3000, duplicates: 1 });
    expect((await receipt('c')).duplicateOf).toBe('b');
  });

  it("retry of a duplicate's original does not mark it duplicate", async () => {
    await addSaved('a');
    await addSaved('b');
    await retry('a');
    await save('a', makeReceipt());
    expect((await receipt('a')).duplicateOf).toBeNull();
    expect((await receipt('b')).duplicateOf).toBe('a');
  });

  it('retry of an original does not flag it because of one declared not a duplicate', async () => {
    await addSaved('a');
    await addSaved('b');
    await notDuplicate(db, 'b');
    await retry('a');
    await save('a', makeReceipt());
    expect(await overview()).toMatchObject({ total: 6000, duplicates: 0 });
  });

  it('a retry that reads the original differently releases the duplicate', async () => {
    await addSaved('a');
    await addSaved('b');
    await retry('a');
    await save('a', makeReceipt(other(1)));
    expect(await overview()).toMatchObject({ total: 6000, duplicates: 0 });
  });

  it('a copy of a receipt waiting for a retry is a duplicate', async () => {
    await addSaved('a');
    await requestRetry(db, 'a');
    await addPending('b');
    expect((await claimNext(db, ['a']))?.id).toBe('b');
    await save('b', makeReceipt());
    expect(await overview()).toMatchObject({ total: 3000, duplicates: 1 });
    expect((await receipt('b')).duplicateOf).toBe('a');
  });

  describe.each<[string, Partial<Transcript>]>([
    ['an unreadable total', { celkem: '3?.00' }],
    ['a currency misread as euro', { mena: 'EUR' }],
    ['a zero total', { celkem: '0.00' }],
  ])('a first photo with %s', (_name, misread) => {
    const shop = { obchod: { nazev: 'Sample Shop', ico: '11111111', prodejna: '1', pokladna: '2' } };

    it('does not push the good one out, and is the original again after a good retry', async () => {
      await addSaved('bad', { ...shop, ...misread });
      await addSaved('good', shop);
      expect(await overview()).toMatchObject({ total: 3000, duplicates: 1, unprocessed: 0 });
      expect((await receipt('bad')).duplicateOf).toBe('good');

      await retry('bad');
      await save('bad', makeReceipt(shop));
      expect(await overview()).toMatchObject({ total: 3000, duplicates: 1, unprocessed: 0 });
      expect((await receipt('bad')).duplicateOf).toBeNull();
      expect((await receipt('good')).duplicateOf).toBe('bad');
    });
  });

  it('deleting the first of a chain leaves the second as the original of the third', async () => {
    await addSaved('a', { cas: null });
    await addSaved('b');
    await addSaved('c', { doklad: 'misread' });
    expect((await receipt('c')).duplicateOf).toBe('a');
    await deleteReceipt(db, 'a');
    expect(await overview()).toMatchObject({ total: 3000, duplicates: 1 });
    expect((await receipt('c')).duplicateOf).toBe('b');
  });

  it('notDuplicate also releases the receipts that match only through it', async () => {
    await addSaved('a', { cas: null });
    await addSaved('b');
    await addSaved('c', { doklad: 'misread' });
    await notDuplicate(db, 'b');
    expect((await receipt('b')).duplicateOf).toBeNull();
    expect((await receipt('c')).duplicateOf).toBe('b');
    expect(await overview()).toMatchObject({ total: 6000, duplicates: 1 });
  });

  it('insertion decides, not the time of the photo', async () => {
    await addSaved('a', {}, '2026-03-20T12:00:00');
    await addSaved('b', {}, '2026-03-19T12:00:00');
    expect((await receipt('b')).duplicateOf).toBe('a');
  });

  it('notDuplicate refuses a receipt that is not a duplicate', async () => {
    await addSaved('a');
    await expectRefused(() => notDuplicate(db, 'a'));
    await expectRefused(() => notDuplicate(db, 'nobody'));
  });
});

describe('categories', () => {
  const bread = (kategorie: string) => ({ polozky: [makeItem({ kategorie })] });
  const categoryOf = async (id: string) => (await receipt(id)).items[0].category;

  it('known item name keeps its first category', async () => {
    await addSaved('a', bread('potraviny/pecivo'));
    await addSaved('b', { ...other(1), ...bread('drogerie') });
    expect(await categoryOf('b')).toBe('potraviny/pecivo');
  });

  it('a fallback for an unknown category is not remembered', async () => {
    await addSaved('a', { polozky: [makeItem({ kategorie: 'ostatni', kategorie_neznama: 'elektro' })] });
    await addSaved('b', { ...other(1), ...bread('drogerie') });
    expect(await categoryOf('a')).toBe('ostatni');
    expect(await categoryOf('b')).toBe('drogerie');
  });

  it('ostatni is a fallback, not remembered for the name', async () => {
    await addSaved('a', bread('ostatni'));
    await addSaved('b', { ...other(1), ...bread('obleceni-obuv') });
    expect(await categoryOf('a')).toBe('ostatni');
    expect(await categoryOf('b')).toBe('obleceni-obuv');
    expect(await db.all('SELECT name, category FROM category_map')).toEqual([
      { name: 'SAMPLE BREAD 500G', category: 'obleceni-obuv' },
    ]);
  });

  it('items without a name do not share a category', async () => {
    const nameless = (kategorie: string) => ({ polozky: [makeItem({ nazev: null, kategorie })] });
    await addSaved('a', nameless('potraviny/pecivo'));
    await addSaved('b', { ...other(1), ...nameless('drogerie') });
    expect(await categoryOf('b')).toBe('drogerie');
  });
});

describe('saving a transcript', () => {
  it('stores it whole, with findings, skipped checks and doubts', async () => {
    const answer = fromModel({ ...makeReceipt(), je_uctenka: true, platby: [], platce_dph: 'ano' });
    if ('invalid' in answer || 'notReceipt' in answer) throw new Error('not a transcript');
    await addProcessing('a');
    expect(await save('a', answer)).toBe('review');
    const saved = await receipt('a');
    expect(saved.transcript).toEqual(answer);
    expect(saved.findings.map((f) => f.check)).toEqual(['necitelny_udaj']);
    expect(saved.skipped).toContain('platby');
    expect(saved).toMatchObject({ status: 'review', shop: 'Sample Shop', date: '2026-03-14', files: ['a.jpg'] });
    expect(saved.items).toEqual([
      { type: 'zbozi', name: 'SAMPLE BREAD 500G', quantity: '1', halere: 3000, category: 'potraviny/pecivo' },
    ]);
  });

  it('only a warning gives done', async () => {
    expect(await addSaved('a', { polozky: [makeItem({ ean: '8590000000009' })] })).toBe('done');
  });

  it('a retry replaces the items', async () => {
    await addSaved('a', { polozky: [makeItem(), makeItem({ poradi: 2 })] });
    await retry('a');
    await save('a', makeReceipt());
    expect((await receipt('a')).items).toHaveLength(1);
  });

  it('refuses a receipt that is not being processed, for example one deleted meanwhile', async () => {
    await addProcessing('a');
    await deleteReceipt(db, 'a');
    await expectRefused(() => save('a', makeReceipt()));
    await expectRefused(() => saveFailure(db, 'a', 'x', 'retry'));
    await addPending('b');
    await expectRefused(() => save('b', makeReceipt()));
    await expectRefused(() => saveFailure(db, 'b', 'x', 'retry'));
  });

  it('two saves at once both happen', async () => {
    await addProcessing('a');
    await addProcessing('b');
    await Promise.all([save('a', makeReceipt()), save('b', makeReceipt())]);
    expect(await overview()).toMatchObject({ total: 3000, duplicates: 1 });
  });
});

describe('failures and retries', () => {
  const failRetry = async (id: string) => {
    await claimNext(db, []);
    await saveFailure(db, id, 'timeout', 'retry');
  };
  const attempts = async (id: string) =>
    (await db.all<{ attempts: number }>('SELECT attempts FROM receipt WHERE id = ?', [id]))[0].attempts;

  it.each(['offline', 'stop'] as const)('%s goes back to pending without counting', async (kind) => {
    await addProcessing('a');
    expect(await saveFailure(db, 'a', 'message', kind)).toBe('pending');
    expect((await receipt('a')).status).toBe('pending');
    expect(await attempts('a')).toBe(0);
  });

  it('the third failed attempt is an error with a message', async () => {
    await addPending('a');
    await failRetry('a');
    await failRetry('a');
    expect((await receipt('a')).status).toBe('pending');
    await failRetry('a');
    expect(await receipt('a')).toMatchObject({ status: 'error', error: 'timeout' });
    expect(await claimNext(db, [])).toBeNull();
  });

  it('retry and success reset attempts', async () => {
    await addPending('a');
    for (let i = 0; i < 3; i += 1) await failRetry('a');
    await requestRetry(db, 'a');
    expect(await attempts('a')).toBe(0);
    expect((await receipt('a')).error).toBeNull();
    await failRetry('a');
    expect(await attempts('a')).toBe(1);
    await claimNext(db, []);
    await save('a', makeReceipt());
    expect(await attempts('a')).toBe(0);
    expect(await receipt('a')).toMatchObject({ status: 'done', error: null });
  });

  it('failed retry of a done receipt returns to done with a message', async () => {
    await addSaved('a');
    await retry('a');
    await saveFailure(db, 'a', 'refused', 'permanent');
    expect(await receipt('a')).toMatchObject({ status: 'done', error: 'refused', totalHalere: 3000 });
  });

  it('a later failure message replaces the earlier one', async () => {
    await addProcessing('a');
    await saveFailure(db, 'a', 'first', 'retry');
    await claimNext(db, []);
    await saveFailure(db, 'a', 'second', 'offline');
    expect((await receipt('a')).error).toBe('second');
  });

  it('failed retry of a review receipt returns to review', async () => {
    await addSaved('a', { celkem: '99.00' });
    await retry('a');
    await saveFailure(db, 'a', 'refused', 'permanent');
    expect((await receipt('a')).status).toBe('review');
  });

  it('an interruption counts as a failed attempt', async () => {
    await addPending('a');
    for (let i = 1; i <= 2; i += 1) {
      await claimNext(db, []);
      await resetInterrupted(db);
      expect((await receipt('a')).status).toBe('pending');
      expect(await attempts('a')).toBe(i);
    }
    await claimNext(db, []);
    await resetInterrupted(db);
    expect(await receipt('a')).toMatchObject({ status: 'error', error: 'Přepis byl přerušen.' });
  });

  it('three interrupted retries of a done receipt return it to done', async () => {
    await addSaved('a');
    await requestRetry(db, 'a');
    for (let i = 0; i < 3; i += 1) {
      await claimNext(db, []);
      await resetInterrupted(db);
    }
    expect((await receipt('a')).status).toBe('done');
  });

  it('an interruption touches every processing receipt and no other', async () => {
    await addSaved('done');
    await addProcessing('a');
    await addProcessing('b');
    await addPending('waiting');
    await resetInterrupted(db);
    const statuses = await Promise.all(['done', 'a', 'b', 'waiting'].map(async (id) => (await receipt(id)).status));
    expect(statuses).toEqual(['done', 'pending', 'pending', 'pending']);
    expect(await attempts('waiting')).toBe(0);
  });

  it('requestRetry refuses a draft, a waiting and a running receipt', async () => {
    await createDraft(db, 'draft', TAKEN);
    await expectRefused(() => requestRetry(db, 'draft'));
    await addPending('a');
    await expectRefused(() => requestRetry(db, 'a'));
    await claimNext(db, []);
    await expectRefused(() => requestRetry(db, 'a'));
    await expectRefused(() => requestRetry(db, 'nobody'));
  });
});

describe('confirmReview', () => {
  it('moves a counted receipt to done', async () => {
    await addSaved('a', { celkem: '99.00' });
    await confirmReview(db, 'a');
    expect((await receipt('a')).status).toBe('done');
    await expectRefused(() => confirmReview(db, 'a'));
  });

  it('clears the message of a failed retry', async () => {
    await addSaved('a', { celkem: '99.00' });
    await retry('a');
    await saveFailure(db, 'a', 'refused', 'permanent');
    expect((await receipt('a')).error).toBe('refused');
    await confirmReview(db, 'a');
    expect(await receipt('a')).toMatchObject({ status: 'done', error: null });
  });

  it('refuses a receipt without total', async () => {
    await addSaved('a', { celkem: null });
    await expectRefused(() => confirmReview(db, 'a'));
  });

  it('refuses a zero total, a foreign currency and a duplicate', async () => {
    await addSaved('zero', { ...other(1), celkem: '0.00' });
    await addSaved('foreign', { ...other(2), mena: 'EUR' });
    await addSaved('a', { celkem: '99.00' });
    await addSaved('b', { celkem: '99.00' });
    for (const id of ['zero', 'foreign', 'b', 'nobody']) await expectRefused(() => confirmReview(db, id));
  });
});

describe('deleteReceipt', () => {
  it('returns the files and leaves nothing behind', async () => {
    await createDraft(db, 'a', TAKEN);
    await addPhoto(db, 'a', '1.jpg');
    await addPhoto(db, 'a', '2.jpg');
    await finishDraft(db, 'a');
    await claimNext(db, []);
    await save('a', makeReceipt());
    expect(await deleteReceipt(db, 'a')).toEqual(['1.jpg', '2.jpg']);
    expect(await snapshot()).toEqual({ receipts: [], photos: [], items: [] });
    expect(await getReceipt(db, 'a')).toBeNull();
  });

  it('refuses an unknown receipt', async () => {
    await expectRefused(() => deleteReceipt(db, 'nobody'));
  });
});

describe('replacePhoto', () => {
  const twoParts = async (id: string) => {
    await createDraft(db, id, TAKEN);
    await addPhoto(db, id, 'first.jpg');
    await addPhoto(db, id, 'second.jpg');
    await finishDraft(db, id);
  };

  it('keeps the order of the photos', async () => {
    await twoParts('a');
    await claimNext(db, []);
    await replacePhoto(db, 'a', 'first.jpg', 'small.jpg');
    expect((await receipt('a')).files).toEqual(['small.jpg', 'second.jpg']);
  });

  it('is refused unless the receipt is being processed and has the photo', async () => {
    await twoParts('a');
    const refused = (id: string, file: string) =>
      expect(replacePhoto(db, id, file, 'small.jpg')).rejects.toBeInstanceOf(WrongStateError);
    await refused('a', 'first.jpg');
    await claimNext(db, []);
    await refused('a', 'other.jpg');
    await deleteReceipt(db, 'a');
    await refused('a', 'first.jpg');
    expect(await db.all('SELECT * FROM photo')).toEqual([]);
  });
});

describe('countPending', () => {
  it('counts the receipts waiting in all months and no others', async () => {
    expect(await countPending(db)).toBe(0);
    await addPending('a', '2026-01-20T12:00:00');
    await addPending('b', '2026-03-20T12:00:00');
    await addPending('c', '2026-03-20T12:00:00');
    await createDraft(db, 'd', TAKEN);
    expect(await countPending(db)).toBe(3);
    await claimNext(db, []);
    expect(await countPending(db)).toBe(2);
  });
});
