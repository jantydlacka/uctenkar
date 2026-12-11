import { makeReceipt, TODAY } from '../core/testReceipt';
import { validate } from '../core/validate';
import type { Db } from '../data/db';
import { addPhoto, claimNext, createDraft, finishDraft, saveTranscript } from '../data/receipts';
import { openTestDb } from '../data/test-db';
import { barFractions, draftBeingPhotographed, extraSums, loadMonth, offersSending } from './month';

describe('barFractions', () => {
  it.each([
    ['nothing', [], []],
    ['one category', [500], [1]],
    ['several', [1000, 500, 0], [1, 0.5, 0]],
    ['a negative one', [1000, -500], [1, 0]],
    ['only negative ones', [-100, -500], [0, 0]],
    ['only zero', [0], [0]],
  ])('%s', (_, amounts, expected) => {
    expect(barFractions(amounts.map((halere) => ({ category: 'c', halere })))).toEqual(expected);
  });
});

describe('extraSums', () => {
  it('leaves out zeros', () => {
    expect(extraSums({ documentDiscounts: 0, unassigned: 0 })).toEqual([]);
  });

  it('names the rest of the total', () => {
    expect(extraSums({ documentDiscounts: -500, unassigned: 10 })).toEqual([
      { label: 'Slevy na doklad', halere: -500 },
      { label: 'Nerozděleno', halere: 10 },
    ]);
  });
});

describe('offersSending', () => {
  it.each([
    [{ running: false, pending: 1 }, true],
    [{ running: true, pending: 1 }, false],
    [{ running: false, pending: 0 }, false],
  ])('%j -> %s', (state, expected) => {
    expect(offersSending(state)).toBe(expected);
  });
});

describe('draftBeingPhotographed', () => {
  const drafts = ['a', 'b'].map((id) => ({ id, takenAt: '2026-03-20T12:00:00', files: ['1.jpg'] }));

  it.each([
    ['b', 'b'],
    ['deleted', undefined],
    [null, undefined],
  ])('%s -> %s', (id, expected) => {
    expect(draftBeingPhotographed(drafts, id)?.id).toBe(expected);
  });
});

describe('loadMonth', () => {
  let db: Db;
  beforeEach(async () => {
    db = await openTestDb();
  });

  const add = async (id: string, takenAt: string) => {
    await createDraft(db, id, takenAt);
    await addPhoto(db, id, `${id}.jpg`);
    await finishDraft(db, id);
  };

  it('of an empty database is the current month', async () => {
    expect(await loadMonth(db, null, '2026-12-11')).toMatchObject({
      month: '2026-12',
      previous: null,
      next: null,
      pending: 0,
      drafts: [],
      overview: { total: 0, receipts: [] },
    });
  });

  it('shows the wanted month, with drafts and waiting receipts of any month', async () => {
    const transcript = makeReceipt();
    await add('old', '2026-03-20T12:00:00');
    await claimNext(db, []);
    await saveTranscript(db, 'old', transcript, validate(transcript, TODAY));
    await add('waiting', '2026-11-20T12:00:00');
    await createDraft(db, 'draft', '2026-12-01T12:00:00');
    await addPhoto(db, 'draft', 'd.jpg');
    expect(await loadMonth(db, '2026-03', '2026-12-11')).toMatchObject({
      month: '2026-03',
      previous: null,
      next: '2026-04',
      pending: 1,
      drafts: [{ id: 'draft' }],
      overview: { total: 3000, receipts: [{ id: 'old' }] },
    });
  });
});
