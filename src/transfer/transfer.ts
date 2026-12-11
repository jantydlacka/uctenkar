import { strFromU8, strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

import type { Db } from '../data/db';
import {
  forgetImportFile,
  forgetUsedImportFiles,
  insertReceipts,
  listCategoryMap,
  listReceiptIds,
  listStoredReceipts,
  listUnusedImportFiles,
  recordImportFiles,
} from '../data/transfer';
import {
  BACKUP_FORMAT,
  checkEntries,
  checkPhotos,
  DATA_ENTRY,
  importedStatus,
  isPaid,
  LIMITS,
  notBackup,
  parseBackup,
  PHOTO_PREFIX,
  planImport,
  startsLikeJpeg,
  tooBig,
} from './backup';
import type { Backup, ImportPlan } from './backup';
import { readZipEntries, readZipEntry, ZipError } from './zip';
import type { ZipEntry, ZipSource } from './zip';

export type TransferDeps = {
  db: Db;
  /** The local date. */
  today: () => string;
  newId: () => string;
  readPhoto: (name: string) => Promise<Uint8Array>;
  /** Never overwrites a photo. */
  writePhoto: (name: string, bytes: Uint8Array) => Promise<void>;
  /** Also resolves when there is no such photo; rejects when it may still be there. */
  deletePhoto: (name: string) => Promise<void>;
  /** For tests; an export never exceeds what an import takes. */
  limits?: typeof LIMITS;
};

export type Progress = (done: number, total: number) => void;

/** What was checked, for the import of the same file. */
export type Inspected = { plan: ImportPlan; backup: Backup; photos: Map<string, ZipEntry> };

export type ImportResult = { added: number; skipped: number; paid: number };

const ignoreProgress: Progress = () => undefined;

/**
 * Deletes the photos an import recorded and no receipt has; for the start of the app, before the queue runs,
 * and the end of every import. Never throws: what it could not delete waits for the next time.
 */
export const removeUnusedImportFiles = async ({ db, deletePhoto }: Pick<TransferDeps, 'db' | 'deletePhoto'>) => {
  const quietly = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch {
      // Left for the next start.
    }
  };
  await quietly(async () => {
    for (const file of await listUnusedImportFiles(db)) {
      await quietly(async () => {
        await deletePhoto(file);
        await forgetImportFile(db, file);
      });
    }
    await forgetUsedImportFiles(db);
  });
};

export const createTransfer = (deps: TransferDeps) => {
  const { db, today, newId, readPhoto, writePhoto, limits = LIMITS } = deps;
  const readBackup = async (): Promise<Backup> => ({
    format: BACKUP_FORMAT,
    receipts: (await listStoredReceipts(db)).map(
      ({ id, takenAt, status, previousStatus, error, notDuplicate, transcript, categories, files }) => ({
        id,
        takenAt,
        status,
        error,
        confirmed: status === 'done' || previousStatus === 'done',
        notDuplicate,
        transcript,
        categories,
        photos: files,
      }),
    ),
    categoryMap: await listCategoryMap(db),
  });

  /** Streams the ZIP to `write` one photo at a time; refuses what the import would refuse. */
  const exportBackup = async (write: (chunk: Uint8Array) => void, onProgress = ignoreProgress) => {
    const backup = await readBackup();
    const names = backup.receipts.flatMap(({ photos }) => photos);
    if (names.length + 1 > limits.entries) tooBig();
    const text = JSON.stringify(backup);
    try {
      parseBackup(text);
    } catch {
      throw new Error('The backup would not import');
    }
    const data = strToU8(text);
    if (data.length > limits.data) tooBig();

    let failure: Error | null = null;
    const zip = new Zip((error, chunk) => {
      if (error) failure = error;
      else write(chunk);
    });
    const add = (entry: ZipDeflate | ZipPassThrough, bytes: Uint8Array) => {
      zip.add(entry);
      entry.push(bytes, true);
      if (failure) throw failure;
    };
    add(new ZipDeflate(DATA_ENTRY), data);
    let total = data.length;
    onProgress(0, names.length);
    for (const [index, name] of names.entries()) {
      const bytes = await readPhoto(name);
      total += bytes.length;
      if (bytes.length > limits.photo || total > limits.total) tooBig();
      add(new ZipPassThrough(PHOTO_PREFIX + name), bytes);
      onProgress(index + 1, names.length);
    }
    zip.end();
    if (failure) throw failure;
    return { receipts: backup.receipts.length };
  };

  const readPhotoEntry = async (source: ZipSource, entry: ZipEntry): Promise<Uint8Array> => {
    const bytes = await readZipEntry(source, entry);
    return startsLikeJpeg(bytes) ? bytes : notBackup();
  };

  /** Checks everything in the file and changes nothing. */
  const inspectBackup = async (source: ZipSource, onProgress = ignoreProgress): Promise<Inspected> => {
    try {
      const { data, photos } = checkEntries(await readZipEntries(source, limits.entries), limits);
      const backup = parseBackup(strFromU8(await readZipEntry(source, data)));
      checkPhotos(backup, new Set(photos.keys()));
      let done = 0;
      onProgress(done, photos.size);
      for (const entry of photos.values()) {
        await readPhotoEntry(source, entry);
        onProgress((done += 1), photos.size);
      }
      return { plan: planImport(backup, await listReceiptIds(db)), backup, photos };
    } catch (error) {
      if (error instanceof ZipError) notBackup();
      throw error;
    }
  };

  /**
   * Records the new names first, then writes the photos under them, then adds the receipts in one transaction.
   * On any failure the database stays as it was; the photos no receipt has are deleted, now or at the next start.
   */
  const importBackup = async (
    source: ZipSource,
    { backup, plan, photos }: Inspected,
    onProgress = ignoreProgress,
  ): Promise<ImportResult> => {
    const named = plan.added.map((receipt) => ({ receipt, files: receipt.photos.map(() => `${newId()}.jpg`) }));
    const total = named.reduce((sum, { files }) => sum + files.length, 0);
    await recordImportFiles(db, named.flatMap(({ files }) => files));
    try {
      let done = 0;
      onProgress(done, total);
      for (const { receipt, files } of named) {
        for (const [index, file] of files.entries()) {
          await writePhoto(file, await readPhotoEntry(source, photos.get(receipt.photos[index]) ?? notBackup()));
          onProgress((done += 1), total);
        }
      }
      const day = today();
      const receipts = named.map(({ receipt, files }) => ({ ...receipt, ...importedStatus(receipt, day), files }));
      const added = new Set(await insertReceipts(db, receipts, backup.categoryMap));
      const kept = plan.added.filter(({ id }) => added.has(id));
      return { added: kept.length, skipped: plan.receipts - kept.length, paid: kept.filter(isPaid).length };
    } catch (error) {
      if (error instanceof ZipError) notBackup();
      throw error;
    } finally {
      await removeUnusedImportFiles(deps);
    }
  };

  return { exportBackup, inspectBackup, importBackup };
};
