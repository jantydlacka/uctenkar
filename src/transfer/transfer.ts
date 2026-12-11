import { strFromU8, strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';

import type { Db } from '../data/db';
import { insertReceipts, listCategoryMap, listReceiptIds, listStoredReceipts } from '../data/transfer';
import {
  BACKUP_FORMAT,
  checkEntries,
  checkPhotos,
  DATA_ENTRY,
  importedStatus,
  LIMITS,
  notBackup,
  parseBackup,
  PHOTO_PREFIX,
  planImport,
  startsLikeJpeg,
  tooBig,
} from './backup';
import type { Backup, BackupReceipt, ImportPlan } from './backup';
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
  deletePhoto: (name: string) => Promise<void>;
};

export type Progress = (done: number, total: number) => void;

/** What was checked, for the import of the same file. */
export type Inspected = { plan: ImportPlan; backup: Backup; photos: Map<string, ZipEntry> };

export type ImportResult = { added: number; skipped: number; paid: number };

const ignoreProgress: Progress = () => undefined;

export const createTransfer = ({ db, today, newId, readPhoto, writePhoto, deletePhoto }: TransferDeps) => {
  const readBackup = async (): Promise<Backup> => ({
    format: BACKUP_FORMAT,
    receipts: (await listStoredReceipts(db)).map(
      ({ id, takenAt, status, previousStatus, notDuplicate, transcript, categories, files }) => ({
        id,
        takenAt,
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
    if (names.length + 1 > LIMITS.entries) tooBig();
    const data = strToU8(JSON.stringify(backup));
    if (data.length > LIMITS.data) tooBig();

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
      if (bytes.length > LIMITS.photo || total > LIMITS.total) tooBig();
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
      const { data, photos } = checkEntries(await readZipEntries(source, LIMITS.entries));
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

  const writePhotos = async (
    source: ZipSource,
    { photos }: Inspected,
    receipts: BackupReceipt[],
    written: string[],
    onProgress: Progress,
  ): Promise<Map<string, string[]>> => {
    const total = receipts.reduce((sum, receipt) => sum + receipt.photos.length, 0);
    const files = new Map<string, string[]>();
    onProgress(written.length, total);
    for (const { id, photos: names } of receipts) {
      const stored: string[] = [];
      for (const name of names) {
        const bytes = await readPhotoEntry(source, photos.get(name) ?? notBackup());
        const file = `${newId()}.jpg`;
        await writePhoto(file, bytes);
        written.push(file);
        stored.push(file);
        onProgress(written.length, total);
      }
      files.set(id, stored);
    }
    return files;
  };

  const deleteAll = async (files: string[]) => {
    for (const file of files) await deletePhoto(file).catch(() => undefined);
  };

  /**
   * Writes the photos of the new receipts under new names, then adds the receipts in one transaction.
   * On any failure it deletes the photos it wrote and the database stays as it was.
   */
  const importBackup = async (
    source: ZipSource,
    inspected: Inspected,
    onProgress = ignoreProgress,
  ): Promise<ImportResult> => {
    const { backup, plan } = inspected;
    const written: string[] = [];
    try {
      const files = await writePhotos(source, inspected, plan.added, written, onProgress);
      const day = today();
      const added = new Set(
        await insertReceipts(
          db,
          plan.added.map((receipt) => ({
            ...receipt,
            ...importedStatus(receipt, day),
            files: files.get(receipt.id) ?? [],
          })),
          backup.categoryMap,
        ),
      );
      await deleteAll(plan.added.filter(({ id }) => !added.has(id)).flatMap(({ id }) => files.get(id) ?? []));
      const receipts = plan.added.filter(({ id }) => added.has(id));
      return {
        added: receipts.length,
        skipped: plan.receipts - receipts.length,
        paid: receipts.filter(({ transcript }) => transcript === null).length,
      };
    } catch (error) {
      await deleteAll(written);
      if (error instanceof ZipError) notBackup();
      throw error;
    }
  };

  return { exportBackup, inspectBackup, importBackup };
};
