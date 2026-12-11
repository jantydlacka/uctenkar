import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { makeItem, makeReceipt, TODAY } from '../core/testReceipt';
import type { Transcript } from '../core/transcript';
import type { Db } from '../data/db';
import {
  addPhoto,
  claimNext,
  confirmReview,
  createDraft,
  finishDraft,
  getReceipt,
  listMonths,
  monthOverview,
  notDuplicate,
  requestRetry,
  saveFailure,
  saveTranscript,
} from '../data/receipts';
import { openTestDb } from '../data/test-db';
import { validate } from '../core/validate';
import { BackupError, checkEntries, LIMITS } from './backup';
import { createTransfer, removeUnusedImportFiles } from './transfer';
import type { TransferDeps } from './transfer';
import { memorySource, readZipEntries } from './zip';

const jpeg = (mark: number) => new Uint8Array([0xff, 0xd8, 0xff, mark, 0xff, 0xd9]);

/** Photos of one app, by name. */
const photoStore = () => {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    readPhoto: async (name: string) => {
      const bytes = files.get(name);
      if (!bytes) throw new Error(`No photo ${name}`);
      return bytes;
    },
    writePhoto: jest.fn(async (name: string, bytes: Uint8Array) => {
      if (files.has(name)) throw new Error('Exists');
      files.set(name, bytes);
    }),
    deletePhoto: jest.fn(async (name: string) => {
      files.delete(name);
    }),
  };
};

const indexOfPhoto = (zip: Uint8Array): number =>
  zip.findIndex((byte, i) => byte === 0xff && zip[i + 1] === 0xd8 && zip[i + 2] === 0xff);

const setUp = async (limits = LIMITS) => {
  const photos = photoStore();
  const db = await openTestDb();
  let next = 0;
  const deps: TransferDeps = { db, today: () => TODAY, newId: () => `new-${(next += 1)}`, limits, ...photos };
  return { db, photos, deps, transfer: createTransfer(deps) };
};

type App = Awaited<ReturnType<typeof setUp>>;

/** A receipt photographed at `takenAt` and, unless `t` is null, transcribed. */
const photographed = async ({ db, photos }: App, id: string, t: Transcript | null, takenAt = '2026-03-14T10:45:00') => {
  await createDraft(db, id, takenAt);
  for (const part of [1, 2]) {
    await addPhoto(db, id, `${id}-${part}.jpg`);
    photos.files.set(`${id}-${part}.jpg`, jpeg(part));
  }
  await finishDraft(db, id);
  if (t === null) return;
  await claimNext(db, []);
  await saveTranscript(db, id, t, validate(t, TODAY));
};

const exported = async ({ transfer }: App): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = [];
  await transfer.exportBackup((chunk) => chunks.push(chunk.slice()));
  return new Uint8Array(chunks.flatMap((chunk) => [...chunk]));
};

const imported = async ({ transfer }: App, zip: Uint8Array) => {
  const source = memorySource(zip);
  return transfer.importBackup(source, await transfer.inspectBackup(source));
};

const overviews = async (db: Db) => {
  const months = await listMonths(db);
  const result = [];
  for (const month of months) {
    const { receipts, ...sums } = await monthOverview(db, month);
    result.push({ month, ...sums, receipts: receipts.map(({ id, duplicateOf }) => ({ id, duplicateOf })) });
  }
  return result;
};

/** What the database holds, to see that nothing changed. */
const snapshot = async (db: Db) => ({
  receipts: await db.all('SELECT * FROM receipt ORDER BY seq'),
  photos: await db.all('SELECT * FROM photo ORDER BY receipt_id, position'),
  items: await db.all('SELECT * FROM item ORDER BY receipt_id, position'),
  categoryMap: await db.all('SELECT * FROM category_map ORDER BY name'),
  importFiles: await db.all('SELECT * FROM import_file'),
});

const dataOf = (zip: Uint8Array) => JSON.parse(strFromU8(unzipSync(zip)['data.json']));

const rezip = (zip: Uint8Array, change: (files: Record<string, Uint8Array>) => void) => {
  const files = unzipSync(zip);
  change(files);
  return zipSync(files, { level: 0 });
};

const withData = (zip: Uint8Array, change: (data: { receipts: Record<string, unknown>[] }) => void) =>
  rezip(zip, (files) => {
    const data = JSON.parse(strFromU8(files['data.json']));
    change(data);
    files['data.json'] = strToU8(JSON.stringify(data));
  });

const OTHER_MONTH = makeReceipt({ datum: '2026-02-03', doklad: '99', celkem: '30.00' });
const FOREIGN = makeReceipt({ mena: 'EUR', doklad: '77' });
const WRONG_TOTAL = makeReceipt({ celkem: '31.00', doklad: '55' });

/** Receipts in each state that can reach a backup. */
const fullApp = async () => {
  const app = await setUp();
  await photographed(app, 'done', makeReceipt());
  await photographed(app, 'copy', makeReceipt());
  await notDuplicate(app.db, 'copy');
  await photographed(app, 'again', makeReceipt());
  await photographed(app, 'february', OTHER_MONTH);
  await photographed(app, 'euro', FOREIGN);
  await photographed(app, 'review', WRONG_TOTAL);
  await photographed(app, 'confirmed', makeReceipt({ celkem: '31.00', doklad: '56' }));
  await app.db.run("UPDATE receipt SET status = 'done' WHERE id = 'confirmed'");
  await photographed(app, 'waiting', null, '2026-04-01T08:00:00');
  await photographed(app, 'failed', null, '2026-04-02T08:00:00');
  await claimNext(app.db, ['waiting']);
  await saveFailure(app.db, 'failed', 'Not a receipt', 'permanent');
  await createDraft(app.db, 'draft', '2026-04-03T08:00:00');
  await addPhoto(app.db, 'draft', 'draft-1.jpg');
  app.photos.files.set('draft-1.jpg', jpeg(9));
  return app;
};

describe('export and import', () => {
  it('export then import into an empty db gives the same month overviews', async () => {
    const source = await fullApp();
    const target = await setUp();
    await imported(target, await exported(source));
    expect(await overviews(target.db)).toEqual(await overviews(source.db));
    expect(await overviews(target.db)).toHaveLength(3);
  });

  it('keeps the transcript, the categories and the photos of a receipt', async () => {
    const source = await setUp();
    const t = makeReceipt({ polozky: [makeItem({ kategorie: 'ostatni', kategorie_neznama: 'kosmetika' })] });
    await photographed(source, 'a', t);
    await source.db.run("UPDATE item SET category = 'drogerie'");
    const target = await setUp();
    await imported(target, await exported(source));
    const receipt = await getReceipt(target.db, 'a');
    expect(receipt).toMatchObject({ transcript: t, status: 'review', takenAt: '2026-03-14T10:45:00' });
    expect(receipt?.items.map(({ category }) => category)).toEqual(['drogerie']);
    expect(receipt?.files.map((file) => target.photos.files.get(file))).toEqual([jpeg(1), jpeg(2)]);
  });

  it('writes the photos under new names', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    const target = await setUp();
    target.photos.files.set('a-1.jpg', jpeg(7));
    await imported(target, await exported(source));
    expect((await getReceipt(target.db, 'a'))?.files).toEqual(['new-1.jpg', 'new-2.jpg']);
    expect(target.photos.files.get('a-1.jpg')).toEqual(jpeg(7));
  });

  it('leaves drafts out', async () => {
    const zip = await exported(await fullApp());
    expect(dataOf(zip).receipts.map(({ id }: { id: string }) => id)).not.toContain('draft');
    expect(Object.keys(unzipSync(zip))).not.toContain('photos/draft-1.jpg');
  });

  it('export has no api key', async () => {
    const zip = await exported(await fullApp());
    const data = dataOf(zip);
    expect(Object.keys(data).sort()).toEqual(['categoryMap', 'format', 'receipts']);
    for (const receipt of data.receipts) {
      expect(Object.keys(receipt).sort()).toEqual(
        ['categories', 'confirmed', 'error', 'id', 'notDuplicate', 'photos', 'status', 'takenAt', 'transcript'].sort(),
      );
    }
    expect(Object.keys(unzipSync(zip)).every((name) => name === 'data.json' || name.startsWith('photos/'))).toBe(true);
    const sources = ['src/transfer', 'src/data'].flatMap((directory) =>
      readdirSync(directory)
        .filter((file) => !file.includes('.test.'))
        .map((file) => readFileSync(join(directory, file), 'utf8')),
    );
    expect(sources.filter((text) => /secure-store|API_KEY|queue\/app/.test(text))).toEqual([]);
  });

  it('importing the same file twice adds nothing', async () => {
    const zip = await exported(await fullApp());
    const target = await setUp();
    const first = await imported(target, zip);
    const before = await snapshot(target.db);
    const files = new Map(target.photos.files);
    const second = await imported(target, zip);
    expect(first).toEqual({ added: 9, skipped: 0, paid: 1 });
    expect(second).toEqual({ added: 0, skipped: 9, paid: 0 });
    expect(await snapshot(target.db)).toEqual(before);
    expect(target.photos.files).toEqual(files);
  });

  it('leaves a receipt the app already has as it is', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    const target = await setUp();
    await photographed(target, 'a', null);
    const plan = await target.transfer.inspectBackup(memorySource(await exported(source)));
    expect(plan.plan).toMatchObject({ receipts: 1, skipped: 1, paid: 0 });
    await imported(target, await exported(source));
    expect((await getReceipt(target.db, 'a'))?.status).toBe('pending');
  });

  it('imported receipt already photographed in the app becomes a duplicate', async () => {
    const source = await setUp();
    await photographed(source, 'archived', makeReceipt());
    const target = await setUp();
    await photographed(target, 'mine', makeReceipt());
    await imported(target, await exported(source));
    expect((await getReceipt(target.db, 'mine'))?.duplicateOf).toBeNull();
    expect((await getReceipt(target.db, 'archived'))?.duplicateOf).toBe('mine');
    expect((await monthOverview(target.db, '2026-03')).total).toBe(3000);
  });

  it('makes a receipt without a transcript that waited or was being sent wait for the queue, as paid', async () => {
    const source = await setUp();
    await photographed(source, 'waiting', null, '2026-03-14T10:00:00');
    await photographed(source, 'sending', null, '2026-03-14T09:00:00');
    await claimNext(source.db, []);
    const target = await setUp();
    const zip = await exported(source);
    expect(dataOf(zip).receipts.map(({ status }: { status: string }) => status)).toEqual(['pending', 'processing']);
    expect((await target.transfer.inspectBackup(memorySource(zip))).plan.paid).toBe(2);
    expect(await imported(target, zip)).toEqual({ added: 2, skipped: 0, paid: 2 });
    expect((await getReceipt(target.db, 'waiting'))?.status).toBe('pending');
    expect((await getReceipt(target.db, 'sending'))?.status).toBe('pending');
  });

  it('keeps a failed receipt without a transcript failed, with its message and photos, and never pays for it', async () => {
    const source = await setUp();
    await photographed(source, 'failed', null);
    await claimNext(source.db, []);
    await saveFailure(source.db, 'failed', 'Not a receipt', 'permanent');
    const target = await setUp();
    const zip = await exported(source);
    expect((await target.transfer.inspectBackup(memorySource(zip))).plan.paid).toBe(0);
    expect(await imported(target, zip)).toEqual({ added: 1, skipped: 0, paid: 0 });
    const receipt = await getReceipt(target.db, 'failed');
    expect(receipt).toMatchObject({ status: 'error', error: 'Not a receipt' });
    expect(receipt?.files.map((file) => target.photos.files.get(file))).toEqual([jpeg(1), jpeg(2)]);
  });

  it('keeps the message of a failed retry of a transcribed receipt', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    await requestRetry(source.db, 'a');
    await claimNext(source.db, []);
    await saveFailure(source.db, 'a', 'Not a receipt', 'permanent');
    const target = await setUp();
    await imported(target, await exported(source));
    expect(await getReceipt(target.db, 'a')).toMatchObject({ status: 'done', error: 'Not a receipt' });
  });

  it('never sends a transcribed receipt again on its own, even one waiting for a retry', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    await requestRetry(source.db, 'a');
    const target = await setUp();
    const zip = await exported(source);
    expect(dataOf(zip).receipts[0].status).toBe('pending');
    expect(await imported(target, zip)).toEqual({ added: 1, skipped: 0, paid: 0 });
    expect((await getReceipt(target.db, 'a'))?.status).toBe('done');
  });

  it('keeps a confirmation of a receipt that waits for a retry', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt({ celkem: '31.00', k_uhrade: '31.00' }));
    await source.db.run('UPDATE item SET halere = 3100');
    await confirmReview(source.db, 'a');
    await requestRetry(source.db, 'a');
    const target = await setUp();
    const zip = await exported(source);
    expect(dataOf(zip).receipts[0]).toMatchObject({ status: 'pending', confirmed: true });
    await imported(target, zip);
    expect((await getReceipt(target.db, 'a'))?.status).toBe('done');
  });

  it('keeps a review the user confirmed', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt({ celkem: '31.00', k_uhrade: '31.00' }));
    await source.db.run("UPDATE item SET halere = 3100");
    await confirmReview(source.db, 'a');
    const target = await setUp();
    await imported(target, await exported(source));
    expect((await getReceipt(target.db, 'a'))?.status).toBe('done');
  });

  it('adds the names of the category map the app does not know, and keeps its own', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt({ polozky: [makeItem({ nazev: 'SOAP', kategorie: 'drogerie' })] }));
    await photographed(source, 'b', makeReceipt({ doklad: '2', polozky: [makeItem({ kategorie: 'ostatni' })] }));
    const target = await setUp();
    await photographed(target, 'c', makeReceipt({ doklad: '3', polozky: [makeItem({ kategorie: 'domacnost' })] }));
    await imported(target, await exported(source));
    expect(await target.db.all('SELECT name, category FROM category_map ORDER BY name')).toEqual([
      { name: 'SAMPLE BREAD 500G', category: 'domacnost' },
      { name: 'SOAP', category: 'drogerie' },
    ]);
  });

  it('does not take ostatni over from the category map of an older backup', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    await source.db.run("UPDATE category_map SET category = 'ostatni'");
    const target = await setUp();
    await imported(target, await exported(source));
    expect(await target.db.all('SELECT name, category FROM category_map')).toEqual([]);
  });

  it('reports progress over every photo', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    const progress: [number, number][] = [];
    await source.transfer.exportBackup(() => undefined, (done, total) => progress.push([done, total]));
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  it('refuses to export more entries than the import takes', async () => {
    const source = await setUp({ ...LIMITS, entries: 2 });
    await photographed(source, 'a', makeReceipt());
    await expect(exported(source)).rejects.toThrow('Záloha je příliš velká.');
    const fits = await setUp({ ...LIMITS, entries: 3 });
    await photographed(fits, 'a', makeReceipt());
    await expect(exported(fits)).resolves.toBeDefined();
  });

  it('refuses to export a data.json bigger than the import takes', async () => {
    const size = async (limits = LIMITS) => {
      const app = await setUp(limits);
      await photographed(app, 'a', makeReceipt());
      return app;
    };
    const data = unzipSync(await exported(await size()))['data.json'].length;
    await expect(exported(await size({ ...LIMITS, data: data - 1 }))).rejects.toThrow('Záloha je příliš velká.');
    await expect(exported(await size({ ...LIMITS, data }))).resolves.toBeDefined();
  });

  it('refuses to export more in total than the import takes', async () => {
    const size = async (limits = LIMITS) => {
      const app = await setUp(limits);
      await photographed(app, 'a', makeReceipt());
      return app;
    };
    const total = Object.values(unzipSync(await exported(await size()))).reduce((sum, bytes) => sum + bytes.length, 0);
    await expect(exported(await size({ ...LIMITS, total: total - 1 }))).rejects.toThrow('Záloha je příliš velká.');
    await expect(exported(await size({ ...LIMITS, total }))).resolves.toBeDefined();
  });

  it('refuses to export data its own import would refuse, before writing anything', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    await source.db.run("UPDATE item SET category = 'kosmetika'");
    const write = jest.fn();
    const failure = source.transfer.exportBackup(write);
    await expect(failure).rejects.toThrow(Error);
    await expect(failure).rejects.not.toThrow(BackupError);
    expect(write).not.toHaveBeenCalled();
  });

  it('a second import works after the first one', async () => {
    const one = await setUp();
    await photographed(one, 'a', makeReceipt());
    const two = await setUp();
    await photographed(two, 'b', makeReceipt({ doklad: '2' }));
    const target = await setUp();
    expect(await imported(target, await exported(one))).toEqual({ added: 1, skipped: 0, paid: 0 });
    expect(await imported(target, await exported(two))).toEqual({ added: 1, skipped: 0, paid: 0 });
    expect((await target.db.all('SELECT id FROM receipt ORDER BY seq')).map((row) => row)).toEqual([
      { id: 'a' },
      { id: 'b' },
    ]);
  });

  it('refuses to export a photo the import would refuse', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    source.photos.files.set('a-1.jpg', new Uint8Array(30 * 1024 * 1024 + 1));
    await expect(exported(source)).rejects.toThrow('Záloha je příliš velká.');
  });
});

describe('a backup that cannot be imported', () => {
  let target: App;
  let zip: Uint8Array;
  let before: Awaited<ReturnType<typeof snapshot>>;

  beforeEach(async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    await photographed(source, 'b', null);
    zip = await exported(source);
    target = await setUp();
    await photographed(target, 'mine', makeReceipt({ doklad: '5' }));
    before = await snapshot(target.db);
  });

  const expectNothingChanged = async () => {
    expect(await snapshot(target.db)).toEqual(before);
    expect([...target.photos.files.keys()].sort()).toEqual(['mine-1.jpg', 'mine-2.jpg']);
  };

  const refused = async (broken: Uint8Array, message = 'Soubor není záloha Útratníku nebo je poškozený.') => {
    await expect(target.transfer.inspectBackup(memorySource(broken))).rejects.toThrow(message);
    await expect(imported(target, broken)).rejects.toThrow(BackupError);
    expect(target.photos.writePhoto).not.toHaveBeenCalled();
    await expectNothingChanged();
  };

  it('broken or foreign zip changes nothing', async () => {
    await refused(strToU8('not a zip'));
    await refused(zip.subarray(0, zip.length - 1));
    await refused(zipSync({ 'readme.txt': strToU8('hello') }));
    await refused(rezip(zip, (files) => (files['data.json'] = strToU8('{"format":1'))));
    const corrupted = zip.slice();
    corrupted[indexOfPhoto(corrupted) + 3] ^= 0xff;
    await refused(corrupted);
  });

  it('zip entry with ../ is refused', async () => {
    await refused(rezip(zip, (files) => (files['photos/../evil.jpg'] = jpeg(3))));
    await refused(
      withData(
        rezip(zip, (files) => {
          files['photos/../a-1.jpg'] = files['photos/a-1.jpg'];
          delete files['photos/a-1.jpg'];
        }),
        (data) => (data.receipts[0].photos = ['../a-1.jpg', 'a-2.jpg']),
      ),
    );
  });

  it('refuses a photo that is not a JPEG', async () => {
    await refused(rezip(zip, (files) => (files['photos/a-1.jpg'] = strToU8('<svg/>'))));
  });

  it('refuses a photo data.json does not name, and a named one that is missing', async () => {
    await refused(rezip(zip, (files) => (files['photos/extra.jpg'] = jpeg(3))));
    await refused(rezip(zip, (files) => delete files['photos/a-2.jpg']));
  });

  it('refuses another format version with its own message', async () => {
    await refused(
      withData(zip, (data) => Object.assign(data, { format: 2 })),
      'Záloha je z novější verze aplikace. Aktualizujte aplikaci.',
    );
  });

  it('deletes the photos it wrote when the database refuses', async () => {
    const failing: Db = {
      ...target.db,
      tx: (fn) =>
        target.db.tx((inside) =>
          fn({
            ...inside,
            run: async (sql, params) => {
              if (sql.includes('INSERT INTO photo') && params?.[0] === 'b') throw new Error('disk full');
              return inside.run(sql, params);
            },
          }),
        ),
    };
    const transfer = createTransfer({ ...target.deps, db: failing });
    const source = memorySource(zip);
    await expect(transfer.importBackup(source, await transfer.inspectBackup(source))).rejects.toThrow('disk full');
    expect(target.photos.writePhoto).toHaveBeenCalledTimes(4);
    expect(target.photos.deletePhoto).toHaveBeenCalledTimes(4);
    await expectNothingChanged();
  });

  it('deletes the photos it wrote when a later one cannot be written', async () => {
    target.photos.writePhoto.mockImplementationOnce(async (name, bytes) => {
      target.photos.files.set(name, bytes);
    });
    target.photos.writePhoto.mockRejectedValueOnce(new Error('disk full'));
    const source = memorySource(zip);
    await expect(target.transfer.importBackup(source, await target.transfer.inspectBackup(source))).rejects.toThrow(
      'disk full',
    );
    await expectNothingChanged();
  });

  it('deletes a photo whose write failed after the file was created', async () => {
    target.photos.writePhoto.mockImplementationOnce(async (name, bytes) => {
      target.photos.files.set(name, bytes.subarray(0, 2));
      throw new Error('disk full');
    });
    const source = memorySource(zip);
    await expect(target.transfer.importBackup(source, await target.transfer.inspectBackup(source))).rejects.toThrow(
      'disk full',
    );
    await expectNothingChanged();
  });

  it('checks again that a photo is a JPEG when it writes it', async () => {
    const inspected = await target.transfer.inspectBackup(memorySource(zip));
    const changed = rezip(zip, (files) => {
      const photo = files['photos/a-1.jpg'];
      files['photos/a-1.jpg'] = photo.map((byte, index) => (index === 0 ? 0x00 : byte));
    });
    const { photos } = checkEntries(await readZipEntries(memorySource(changed), LIMITS.entries));
    await expect(target.transfer.importBackup(memorySource(changed), { ...inspected, photos })).rejects.toThrow(
      'Soubor není záloha Útratníku nebo je poškozený.',
    );
    await expectNothingChanged();
  });

  it('skips a receipt added since the check and deletes its photos', async () => {
    const source = memorySource(zip);
    const inspected = await target.transfer.inspectBackup(source);
    await photographed(target, 'a', null);
    const files = [...target.photos.files.keys()];
    expect(await target.transfer.importBackup(source, inspected)).toEqual({ added: 1, skipped: 1, paid: 1 });
    expect([...target.photos.files.keys()]).toEqual([...files, 'new-3.jpg', 'new-4.jpg']);
  });
});

describe('an import cut off at any step', () => {
  it('leaves, after the next start, exactly the photos the receipts name', async () => {
    const source = await setUp();
    await photographed(source, 'a', makeReceipt());
    await photographed(source, 'b', makeReceipt({ doklad: '2' }));
    const zip = await exported(source);
    let completed = false;
    let step = 0;
    while (!completed) {
      step += 1;
      const target = await setUp();
      await photographed(target, 'mine', makeReceipt({ doklad: '5' }));
      const inspected = await target.transfer.inspectBackup(memorySource(zip));
      // Added since the check, so the import skips it and deletes the photos it wrote for it.
      await photographed(target, 'a', null);
      // A step that never ends stands for the app being killed there: nothing after it runs, no catch either.
      let reach: () => void = () => undefined;
      const killed = new Promise<'killed'>((resolve) => (reach = () => resolve('killed')));
      let effects = 0;
      const killsHere = () => (effects += 1) === step;
      const hang = <T,>(): Promise<T> => {
        reach();
        return new Promise<T>(() => undefined);
      };
      const db: Db = {
        ...target.db,
        tx: async (fn) => {
          if (killsHere()) return hang();
          const result = await target.db.tx(fn);
          return killsHere() ? hang() : result;
        },
        run: async (sql, params) => (killsHere() ? hang() : target.db.run(sql, params)),
        all: async <T,>(sql: string, params?: (string | number | null)[]) =>
          killsHere() ? hang<T[]>() : target.db.all<T>(sql, params),
      };
      const transfer = createTransfer({
        ...target.deps,
        db,
        writePhoto: async (name, bytes) => {
          if (!killsHere()) return target.photos.writePhoto(name, bytes);
          target.photos.files.set(name, bytes.subarray(0, 2));
          return hang();
        },
        deletePhoto: async (name) => (killsHere() ? hang() : target.photos.deletePhoto(name)),
      });
      const outcome = await Promise.race([
        transfer.importBackup(memorySource(zip), inspected).then(() => 'done' as const),
        killed,
      ]);
      completed = outcome === 'done';

      await removeUnusedImportFiles(target.deps);
      const named = await target.db.all<{ file: string }>('SELECT file FROM photo ORDER BY file');
      expect([...target.photos.files.keys()].sort()).toEqual(named.map(({ file }) => file));
      for (const id of ['a', 'b']) {
        const files = (await getReceipt(target.db, id))?.files ?? [];
        expect(files.map((file) => target.photos.files.get(file))).toEqual(files.length ? [jpeg(1), jpeg(2)] : []);
      }
      expect(await target.db.all('SELECT file FROM import_file')).toEqual([]);
    }
    expect(step).toBeGreaterThan(10);
  });
});
