import { FALLBACK_CATEGORY } from '../core/categories';
import type { Status } from '../core/status';
import type { Transcript } from '../core/transcript';
import type { ValidateResult } from '../core/validate';
import type { Db } from './db';
import { itemHalere, recomputeDuplicates, SET_TRANSCRIPT, transcriptValues } from './receipts';

export type StoredReceipt = {
  id: string;
  takenAt: string;
  /** Drafts are never listed. */
  status: Exclude<Status, 'draft'>;
  previousStatus: Status | null;
  error: string | null;
  notDuplicate: boolean;
  transcript: Transcript | null;
  /** Of the items, in their order. */
  categories: string[];
  files: string[];
};

export type NewReceipt = Omit<StoredReceipt, 'previousStatus'> & { validation: ValidateResult | null };

export type CategoryMapEntry = { name: string; category: string };

const valuesOf = (rows: { value: string }[]) => rows.map(({ value }) => value);

/** Every receipt but drafts, from the first one inserted. */
export const listStoredReceipts = (db: Db): Promise<StoredReceipt[]> =>
  db.tx(async (inside) => {
    const rows = await inside.all<{
      id: string;
      takenAt: string;
      status: Exclude<Status, 'draft'>;
      previousStatus: Status | null;
      error: string | null;
      notDuplicate: number;
      transcript: string | null;
    }>(
      `SELECT id, taken_at AS takenAt, status, previous_status AS previousStatus, error,
         not_duplicate AS notDuplicate, transcript
       FROM receipt WHERE status <> 'draft' ORDER BY seq`,
    );
    const result: StoredReceipt[] = [];
    for (const row of rows) {
      result.push({
        ...row,
        notDuplicate: row.notDuplicate !== 0,
        transcript: row.transcript === null ? null : (JSON.parse(row.transcript) as Transcript),
        categories: valuesOf(
          await inside.all('SELECT category AS value FROM item WHERE receipt_id = ? ORDER BY position', [row.id]),
        ),
        files: valuesOf(
          await inside.all('SELECT file AS value FROM photo WHERE receipt_id = ? ORDER BY position', [row.id]),
        ),
      });
    }
    return result;
  });

export const listCategoryMap = (db: Db): Promise<CategoryMapEntry[]> =>
  db.all('SELECT name, category FROM category_map ORDER BY name');

export const listReceiptIds = async (db: Db): Promise<Set<string>> =>
  new Set(valuesOf(await db.all('SELECT id AS value FROM receipt')));

const insert = async (inside: Db, receipt: NewReceipt): Promise<void> => {
  const { id, takenAt, status, error, notDuplicate, transcript, validation, categories, files } = receipt;
  await inside.run('INSERT INTO receipt (id, status, taken_at, error, not_duplicate) VALUES (?, ?, ?, ?, ?)', [
    id,
    status,
    takenAt,
    error,
    notDuplicate ? 1 : 0,
  ]);
  for (const [index, file] of files.entries()) {
    await inside.run('INSERT INTO photo (receipt_id, position, file) VALUES (?, ?, ?)', [id, index + 1, file]);
  }
  if (transcript === null || validation === null) return;
  await inside.run(
    `UPDATE receipt SET ${SET_TRANSCRIPT} WHERE id = ?`,
    [...transcriptValues(transcript, validation), id],
  );
  for (const [index, item] of transcript.polozky.entries()) {
    await inside.run(
      `INSERT INTO item (receipt_id, position, type, name, quantity, halere, category)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, index + 1, item.typ, item.nazev, item.mnozstvi, itemHalere(item), categories[index]],
    );
  }
};

/**
 * In one transaction; a receipt whose id exists by now is left out, and so is a name already in the
 * category map. Returns the ids added.
 */
export const insertReceipts = (db: Db, receipts: NewReceipt[], categoryMap: CategoryMapEntry[]): Promise<string[]> =>
  db.tx(async (inside) => {
    const existing = await listReceiptIds(inside);
    const added = receipts.filter(({ id }) => !existing.has(id));
    for (const receipt of added) await insert(inside, receipt);
    for (const { name, category } of categoryMap) {
      if (category === FALLBACK_CATEGORY) continue;
      await inside.run('INSERT INTO category_map (name, category) VALUES (?, ?) ON CONFLICT (name) DO NOTHING', [
        name,
        category,
      ]);
    }
    await recomputeDuplicates(inside);
    return added.map(({ id }) => id);
  });

/** Before any of the files is created, so that an interrupted import leaves nothing unknown behind. */
export const recordImportFiles = (db: Db, files: string[]): Promise<void> =>
  db.tx(async (inside) => {
    for (const file of files) await inside.run('INSERT INTO import_file (file) VALUES (?)', [file]);
  });

/** Recorded files no receipt has; a referenced one is never listed. */
export const listUnusedImportFiles = async (db: Db): Promise<string[]> =>
  valuesOf(
    await db.all('SELECT file AS value FROM import_file WHERE file NOT IN (SELECT file FROM photo) ORDER BY file'),
  );

/** Only once the file is gone. */
export const forgetImportFile = (db: Db, file: string): Promise<void> =>
  db.run('DELETE FROM import_file WHERE file = ?', [file]);

export const forgetUsedImportFiles = (db: Db): Promise<void> =>
  db.run('DELETE FROM import_file WHERE file IN (SELECT file FROM photo)');
