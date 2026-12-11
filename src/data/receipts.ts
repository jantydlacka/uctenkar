import { FALLBACK_CATEGORY } from '../core/categories';
import { findDuplicates } from '../core/duplicates';
import type { DuplicateKeys } from '../core/duplicates';
import { parseDecimal, readHalere, toHalere } from '../core/money';
import { buildOverview, monthOf } from '../core/overview';
import type { ItemAmount, Overview, ReceiptRow } from '../core/overview';
import { afterFailure, isCountable, isCounted, statusOf } from '../core/status';
import type { FailureKind, Status } from '../core/status';
import type { ItemType, Transcript, TranscriptItem } from '../core/transcript';
import { validate } from '../core/validate';
import type { Finding, ValidateResult } from '../core/validate';
import type { Db, SqlValue } from './db';

export type ReceiptItem = {
  type: ItemType;
  name: string | null;
  quantity: string | null;
  /** After the discounts of the line; null = unreadable. */
  halere: number | null;
  category: string;
};

export type ReceiptDetail = ReceiptRow &
  ValidateResult & { attempts: number; transcript: Transcript | null; items: ReceiptItem[]; files: string[] };

export type Draft = { id: string; takenAt: string; files: string[] };

/** The receipt does not exist or its status does not allow the action; nothing was changed. */
export class WrongStateError extends Error {
  constructor() {
    super('S účtenkou to teď nejde udělat.');
    this.name = 'WrongStateError';
  }
}

const RECEIPT_COLUMNS = `id, status, taken_at AS takenAt, date, shop, currency,
  total_halere AS totalHalere, document_discount_halere AS documentDiscountHalere,
  error, duplicate_of AS duplicateOf`;

/** For statements ending with RETURNING: no row means that the condition did not hold. */
const changeOrThrow = async (db: Db, sql: string, params: SqlValue[]): Promise<void> => {
  const changed = await db.all(sql, params);
  if (changed.length === 0) throw new WrongStateError();
};

const photoFiles = async (db: Db, id: string): Promise<string[]> => {
  const photos = await db.all<{ file: string }>(
    'SELECT file FROM photo WHERE receipt_id = ? ORDER BY position',
    [id],
  );
  return photos.map((photo) => photo.file);
};

/** `takenAt` is local time without a zone, `YYYY-MM-DDTHH:mm:ss`; it decides the month. */
export const createDraft = (db: Db, id: string, takenAt: string): Promise<void> =>
  db.run("INSERT INTO receipt (id, status, taken_at) VALUES (?, 'draft', ?)", [id, takenAt]);

export const addPhoto = (db: Db, id: string, file: string): Promise<void> =>
  changeOrThrow(
    db,
    `INSERT INTO photo (receipt_id, position, file)
     SELECT id, (SELECT COUNT(*) FROM photo WHERE receipt_id = receipt.id) + 1, ?
     FROM receipt WHERE id = ? AND status = 'draft' RETURNING receipt_id`,
    [file, id],
  );

/** Only while the receipt is being processed. */
export const replacePhoto = (db: Db, id: string, oldFile: string, newFile: string): Promise<void> =>
  changeOrThrow(
    db,
    `UPDATE photo SET file = ? WHERE receipt_id = ? AND file = ?
       AND EXISTS (SELECT 1 FROM receipt WHERE id = photo.receipt_id AND status = 'processing')
     RETURNING receipt_id`,
    [newFile, id, oldFile],
  );

export const finishDraft = (db: Db, id: string): Promise<void> =>
  changeOrThrow(
    db,
    `UPDATE receipt SET status = 'pending'
     WHERE id = ? AND status = 'draft' AND EXISTS (SELECT 1 FROM photo WHERE receipt_id = receipt.id)
     RETURNING id`,
    [id],
  );

export const listDrafts = (db: Db): Promise<Draft[]> =>
  db.tx(async (inside) => {
    const drafts = await inside.all<Omit<Draft, 'files'>>(
      "SELECT id, taken_at AS takenAt FROM receipt WHERE status = 'draft' ORDER BY seq",
    );
    const result: Draft[] = [];
    for (const draft of drafts) result.push({ ...draft, files: await photoFiles(inside, draft.id) });
    return result;
  });

/** Receipts of any month that wait to be sent. */
export const countPending = async (db: Db): Promise<number> => {
  const [{ count }] = await db.all<{ count: number }>(
    "SELECT COUNT(*) AS count FROM receipt WHERE status = 'pending'",
  );
  return count;
};

/** Takes the waiting receipt with the fewest attempts, the oldest of them. */
export const claimNext = (db: Db, skipIds: string[]): Promise<{ id: string; files: string[] } | null> =>
  db.tx(async (inside) => {
    const [claimed] = await inside.all<{ id: string }>(
      `UPDATE receipt SET status = 'processing'
       WHERE seq = (
         SELECT seq FROM receipt
         WHERE status = 'pending' AND id NOT IN (${skipIds.map(() => '?').join(', ')})
         ORDER BY attempts, taken_at, seq LIMIT 1
       )
       RETURNING id`,
      skipIds,
    );
    return claimed ? { id: claimed.id, files: await photoFiles(inside, claimed.id) } : null;
  });

const recordFailure = async (inside: Db, id: string, message: string, kind: FailureKind): Promise<Status> => {
  const [receipt] = await inside.all<{ attempts: number; previousStatus: Status | null }>(
    `SELECT attempts, previous_status AS previousStatus FROM receipt
     WHERE id = ? AND status = 'processing'`,
    [id],
  );
  if (!receipt) throw new WrongStateError();
  const { status, attempts } = afterFailure(receipt, kind);
  await inside.run(
    `UPDATE receipt SET status = ?, attempts = ?, error = ?,
       previous_status = CASE WHEN ? = 'pending' THEN previous_status END
     WHERE id = ?`,
    [status, attempts, message, status, id],
  );
  return status;
};

export const saveFailure = (db: Db, id: string, message: string, kind: FailureKind): Promise<Status> =>
  db.tx((inside) => recordFailure(inside, id, message, kind));

/** For the start of the app. An interruption counts as an attempt, so a crash cannot repeat a paid call forever. */
export const resetInterrupted = (db: Db): Promise<void> =>
  db.tx(async (inside) => {
    const interrupted = await inside.all<{ id: string }>(
      "SELECT id FROM receipt WHERE status = 'processing' ORDER BY seq",
    );
    for (const { id } of interrupted) await recordFailure(inside, id, 'Přepis byl přerušen.', 'retry');
  });

type DuplicateRow = Omit<DuplicateKeys, 'countable' | 'notDuplicate'> & {
  currency: string | null;
  notDuplicate: number;
  duplicateOf: string | null;
};

/** Must run after any change of transcripts, of their order or of `not_duplicate`. */
export const recomputeDuplicates = (db: Db): Promise<void> =>
  db.tx(async (inside) => {
    const rows = await inside.all<DuplicateRow>(
      `SELECT id, company_id AS companyId, store, cash_desk AS cashDesk, date, time, document,
         currency, total_halere AS totalHalere, not_duplicate AS notDuplicate, duplicate_of AS duplicateOf
       FROM receipt WHERE transcript IS NOT NULL ORDER BY seq`,
    );
    const duplicates = findDuplicates(
      rows.map((row) => ({
        ...row,
        countable: isCountable(row),
        notDuplicate: row.notDuplicate !== 0,
      })),
    );
    for (const { id, duplicateOf } of rows) {
      const original = duplicates.get(id) ?? null;
      if (original !== duplicateOf) {
        await inside.run('UPDATE receipt SET duplicate_of = ? WHERE id = ?', [original, id]);
      }
    }
  });

const readScaled = (text: string | null): bigint | null => (text === null ? null : parseDecimal(text));

/** After the discounts of the line; null = unreadable. */
export const itemHalere = (item: TranscriptItem): number | null => {
  let sum = 0n;
  for (const text of [item.cena, ...item.slevy.map((discount) => discount.castka)]) {
    const amount = readScaled(text);
    if (amount === null) return null;
    sum += amount;
  }
  return toHalere(sum);
};

const documentDiscount = (t: Transcript): number =>
  toHalere(t.slevy_dokladu.reduce((sum, discount) => sum + (readScaled(discount.castka) ?? 0n), 0n));

const possibleDate = (t: Transcript, { findings }: ValidateResult): string | null =>
  findings.some((finding) => finding.check === 'datum_mimo_rozsah') ? null : t.datum;

/** The category first seen with the name wins over what the model says now. */
const settleCategory = async (inside: Db, item: TranscriptItem): Promise<string> => {
  if (item.nazev === null) return item.kategorie;
  if (item.kategorie_neznama === null && item.kategorie !== FALLBACK_CATEGORY) {
    await inside.run('INSERT INTO category_map (name, category) VALUES (?, ?) ON CONFLICT (name) DO NOTHING', [
      item.nazev,
      item.kategorie,
    ]);
  }
  const [known] = await inside.all<{ category: string }>(
    'SELECT category FROM category_map WHERE name = ?',
    [item.nazev],
  );
  return known?.category ?? item.kategorie;
};

const replaceItems = async (inside: Db, id: string, items: TranscriptItem[]): Promise<void> => {
  await inside.run('DELETE FROM item WHERE receipt_id = ?', [id]);
  for (const [index, item] of items.entries()) {
    await inside.run(
      `INSERT INTO item (receipt_id, position, type, name, quantity, halere, category)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        index + 1,
        item.typ,
        item.nazev,
        item.mnozstvi,
        itemHalere(item),
        await settleCategory(inside, item),
      ],
    );
  }
};

/** What the receipt keeps of its transcript. */
export const transcriptValues = (t: Transcript, v: ValidateResult): SqlValue[] => [
  possibleDate(t, v),
  t.cas,
  t.obchod.nazev,
  t.obchod.ico,
  t.obchod.prodejna,
  t.obchod.pokladna,
  t.doklad,
  t.mena,
  readHalere(t.celkem),
  documentDiscount(t),
  JSON.stringify(t),
  JSON.stringify(v),
];

const TRANSCRIPT_COLUMNS = [
  'date', 'time', 'shop', 'company_id', 'store', 'cash_desk', 'document',
  'currency', 'total_halere', 'document_discount_halere', 'transcript', 'findings',
];

/** Sets the columns from `transcriptValues`. */
export const SET_TRANSCRIPT = `(${TRANSCRIPT_COLUMNS.join(', ')}) = (${TRANSCRIPT_COLUMNS.map(() => '?').join(', ')})`;

/**
 * Throws `WrongStateError` unless the receipt is being processed (it may have been deleted meanwhile).
 * `v` must come from `validate` with the local date, like `takenAt`.
 */
export const saveTranscript = (db: Db, id: string, t: Transcript, v: ValidateResult): Promise<Status> =>
  db.tx(async (inside) => {
    const status = statusOf(t, v);
    await changeOrThrow(
      inside,
      `UPDATE receipt SET status = ?, previous_status = NULL, attempts = 0, error = NULL,
         ${SET_TRANSCRIPT}
       WHERE id = ? AND status = 'processing' RETURNING id`,
      [status, ...transcriptValues(t, v), id],
    );
    await replaceItems(inside, id, t.polozky);
    await recomputeDuplicates(inside);
    return status;
  });

/**
 * Only what was found and skipped changes. A transcript that cannot be read or checked is left as it is:
 * this runs while the database opens, so it must not fail.
 */
export const revalidateStored = async (db: Db, today: string): Promise<void> => {
  const rows = await db.all<{ id: string; transcript: string }>(
    'SELECT id, transcript FROM receipt WHERE transcript IS NOT NULL',
  );
  for (const { id, transcript } of rows) {
    let result: ValidateResult;
    try {
      result = validate(JSON.parse(transcript) as Transcript, today);
    } catch {
      continue;
    }
    await db.run('UPDATE receipt SET findings = ? WHERE id = ?', [JSON.stringify(result), id]);
  }
};

/** The old transcript stays and counts until a new one replaces it. */
export const requestRetry = (db: Db, id: string): Promise<void> =>
  changeOrThrow(
    db,
    `UPDATE receipt SET status = 'pending', attempts = 0, error = NULL,
       previous_status = CASE WHEN transcript IS NOT NULL THEN status END
     WHERE id = ? AND status IN ('done', 'review', 'error') RETURNING id`,
    [id],
  );

/** Only a receipt that is in the total. */
export const confirmReview = (db: Db, id: string): Promise<void> =>
  db.tx(async (inside) => {
    const receipt = await findReceipt(inside, id);
    if (receipt?.status !== 'review' || !isCounted(receipt)) {
      throw new WrongStateError();
    }
    await inside.run("UPDATE receipt SET status = 'done', error = NULL WHERE id = ?", [id]);
  });

export const notDuplicate = (db: Db, id: string): Promise<void> =>
  db.tx(async (inside) => {
    await changeOrThrow(
      inside,
      'UPDATE receipt SET not_duplicate = 1 WHERE id = ? AND duplicate_of IS NOT NULL RETURNING id',
      [id],
    );
    await recomputeDuplicates(inside);
  });

/** Returns the photo files for the caller to delete. */
export const deleteReceipt = (db: Db, id: string): Promise<string[]> =>
  db.tx(async (inside) => {
    const files = await photoFiles(inside, id);
    await changeOrThrow(inside, 'DELETE FROM receipt WHERE id = ? RETURNING id', [id]);
    await inside.run('DELETE FROM photo WHERE receipt_id = ?', [id]);
    await inside.run('DELETE FROM item WHERE receipt_id = ?', [id]);
    await recomputeDuplicates(inside);
    return files;
  });

const listReceipts = (db: Db): Promise<ReceiptRow[]> =>
  db.all<ReceiptRow>(`SELECT ${RECEIPT_COLUMNS} FROM receipt WHERE status <> 'draft' ORDER BY seq DESC`);

const findReceipt = async (db: Db, id: string): Promise<ReceiptRow | undefined> =>
  (await db.all<ReceiptRow>(`SELECT ${RECEIPT_COLUMNS} FROM receipt WHERE id = ?`, [id]))[0];

/** Months with any receipt, `YYYY-MM`, from the newest. */
export const listMonths = async (db: Db): Promise<string[]> => {
  const receipts = await listReceipts(db);
  return [...new Set(receipts.map(monthOf))].sort().reverse();
};

export const monthOverview = (db: Db, month: string): Promise<Overview> =>
  db.tx(async (inside) =>
    buildOverview(
      month,
      await listReceipts(inside),
      await inside.all<ItemAmount>('SELECT receipt_id AS receiptId, category, halere FROM item'),
    ),
  );

type StoredJson = { attempts: number; transcript: string | null; findings: string | null };

const parseStored = ({ transcript, findings }: Omit<StoredJson, 'attempts'>) => {
  const unread = { transcript: null, findings: [] as Finding[], skipped: [] as string[] };
  if (transcript === null || findings === null) return unread;
  try {
    return {
      transcript: JSON.parse(transcript) as Transcript,
      ...(JSON.parse(findings) as ValidateResult),
    };
  } catch {
    return { ...unread, error: 'Uložený přepis nejde přečíst.' };
  }
};

export const getReceipt = (db: Db, id: string): Promise<ReceiptDetail | null> =>
  db.tx(async (inside) => {
    const receipt = await findReceipt(inside, id);
    if (!receipt) return null;
    const [{ attempts, ...stored }] = await inside.all<StoredJson>(
      'SELECT attempts, transcript, findings FROM receipt WHERE id = ?',
      [id],
    );
    const items = await inside.all<ReceiptItem>(
      'SELECT type, name, quantity, halere, category FROM item WHERE receipt_id = ? ORDER BY position',
      [id],
    );
    return { ...receipt, attempts, ...parseStored(stored), items, files: await photoFiles(inside, id) };
  });
