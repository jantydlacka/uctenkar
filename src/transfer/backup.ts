import { CATEGORIES } from '../core/categories';
import { readHalere } from '../core/money';
import { isCountable, statusOf } from '../core/status';
import type { Status } from '../core/status';
import { isObject } from '../core/transcript';
import type { Transcript, TranscriptItem } from '../core/transcript';
import { validate } from '../core/validate';
import type { ValidateResult } from '../core/validate';

// The backup is a ZIP with `data.json` and `photos/<name>`, the same for the app and for the archive.

export const BACKUP_FORMAT = 1;

export const DATA_ENTRY = 'data.json';
export const PHOTO_PREFIX = 'photos/';

const MB = 1024 * 1024;

/** Also bounds what an export may write, so that every export can be imported. */
export const LIMITS = { entries: 10_000, data: 16 * MB, photo: 30 * MB, total: 1024 * MB };

export type BackupReceipt = {
  id: string;
  /** Local time without a zone, as in the database. */
  takenAt: string;
  status: Exclude<Status, 'draft'>;
  /** Why the last transcription failed. */
  error: string | null;
  /** Accepted as done; a review found again on import does not undo it if the amount can be counted. */
  confirmed: boolean;
  notDuplicate: boolean;
  transcript: Transcript | null;
  /** Category of each item of the transcript, in its order. */
  categories: string[];
  photos: string[];
};

export type Backup = {
  format: typeof BACKUP_FORMAT;
  receipts: BackupReceipt[];
  categoryMap: { name: string; category: string }[];
};

/** Its message is meant for the user. */
export class BackupError extends Error {}

const NOT_BACKUP = 'Soubor není záloha Účtenkáře nebo je poškozený.';
const TOO_BIG = 'Záloha je příliš velká.';
const NEWER = 'Záloha je z novější verze aplikace. Aktualizujte aplikaci.';

export const notBackup = (): never => {
  throw new BackupError(NOT_BACKUP);
};

export const tooBig = (): never => {
  throw new BackupError(TOO_BIG);
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TAKEN_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;
const STATUSES: readonly unknown[] = ['done', 'review', 'pending', 'processing', 'error'];
// A plain file name: no directories, no `..`, nothing a file system could read differently.
const PHOTO_NAME = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.jpe?g$/i;
const MAX_NAME = 100;
const ITEM_TYPES: readonly unknown[] = ['zbozi', 'zaloha', 'sleva', 'storno'];

const isLocalDateTime = (value: unknown): boolean => {
  const parts = typeof value === 'string' ? TAKEN_AT.exec(value) : null;
  if (parts === null) return false;
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second)).toISOString().slice(0, 19) === value;
};

const isPhotoName = (name: string): boolean => name.length <= MAX_NAME && PHOTO_NAME.test(name);

export const startsLikeJpeg = (bytes: Uint8Array): boolean =>
  bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

/** Splits the entries of the ZIP; refuses any other entry and declared sizes over the limits. */
export const checkEntries = <E extends { name: string; size: number }>(entries: E[], limits = LIMITS) => {
  let data: E | undefined;
  const photos = new Map<string, E>();
  let total = 0;
  for (const entry of entries) {
    const photo = entry.name.startsWith(PHOTO_PREFIX) ? entry.name.slice(PHOTO_PREFIX.length) : null;
    if (entry.name === DATA_ENTRY) data = entry;
    else if (photo !== null && isPhotoName(photo)) photos.set(photo, entry);
    else notBackup();
    if (entry.size > (photo === null ? limits.data : limits.photo)) tooBig();
    total += entry.size;
  }
  if (total > limits.total) tooBig();
  return { data: data ?? notBackup(), photos };
};

const allDifferent = <T>(values: T[]): boolean => new Set(values).size === values.length;

const isText = (value: unknown): boolean => value === null || typeof value === 'string';
const isRate = (value: unknown): boolean => value === null || (Number.isInteger(value) && (value as number) >= 0);
const isCategory = (value: unknown): boolean => typeof value === 'string' && CATEGORIES.includes(value);

const has = (value: unknown, fields: Record<string, (field: unknown) => boolean>): value is Record<string, unknown> =>
  isObject(value) && Object.entries(fields).every(([name, check]) => check(value[name]));

const listOf =
  (check: (element: unknown) => boolean) =>
  (value: unknown): value is unknown[] =>
    Array.isArray(value) && value.every(check);

const isItem = (value: unknown): boolean =>
  has(value, {
    poradi: (poradi) => Number.isInteger(poradi) && (poradi as number) >= 1,
    typ: (typ) => ITEM_TYPES.includes(typ),
    nazev: isText,
    mnozstvi: isText,
    jednotka: isText,
    cena_za_jednotku: isText,
    cena: isText,
    slevy: listOf((discount) => has(discount, { nazev: isText, castka: isText })),
    ean: isText,
    dph_sazba: isRate,
    kategorie: isCategory,
    kategorie_neznama: isText,
  });

const isTranscript = (value: unknown): value is Transcript =>
  has(value, {
    mena: isText,
    obchod: (shop) => has(shop, { nazev: isText, ico: isText, prodejna: isText, pokladna: isText }),
    datum: isText,
    cas: isText,
    doklad: isText,
    celkem: isText,
    zaokrouhleni: isText,
    k_uhrade: isText,
    platce_dph: (flag) => flag === null || typeof flag === 'boolean',
    polozky: listOf(isItem),
    slevy_dokladu: listOf((discount) => has(discount, { nazev: isText, castka: isText, dph_sazba: isRate })),
    platby: listOf((payment) => has(payment, { typ: isText, castka: isText, vraceno: isText })),
    dph_rekapitulace: (recap) =>
      recap === null || listOf((row) => has(row, { sazba: isRate, zaklad: isText, dph: isText, celkem: isText }))(recap),
    necitelne_udaje: listOf((text) => typeof text === 'string'),
  }) && allDifferent((value.polozky as TranscriptItem[]).map(({ poradi }) => poradi));

const isReceipt = (value: unknown): value is BackupReceipt =>
  has(value, {
    id: (id) => typeof id === 'string' && ID.test(id),
    takenAt: isLocalDateTime,
    status: (status) => STATUSES.includes(status),
    error: isText,
    confirmed: (flag) => typeof flag === 'boolean',
    notDuplicate: (flag) => typeof flag === 'boolean',
    transcript: (transcript) => transcript === null || isTranscript(transcript),
    categories: listOf(isCategory),
    photos: (photos) => listOf((name) => typeof name === 'string' && isPhotoName(name))(photos) && photos.length > 0,
  }) && (value.categories as string[]).length === ((value.transcript as Transcript | null)?.polozky.length ?? 0);

/** Refuses anything but a complete backup this version can read. */
export const parseBackup = (text: string): Backup => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return notBackup();
  }
  if (isObject(json) && typeof json.format === 'number' && json.format > BACKUP_FORMAT) {
    throw new BackupError(NEWER);
  }
  const valid =
    has(json, {
      format: (format) => format === BACKUP_FORMAT,
      receipts: listOf(isReceipt),
      categoryMap: listOf((entry) => has(entry, { name: (name) => typeof name === 'string', category: isCategory })),
    }) &&
    allDifferent((json.receipts as BackupReceipt[]).map(({ id }) => id)) &&
    allDifferent((json.receipts as BackupReceipt[]).flatMap(({ photos }) => photos));
  return valid ? (json as Backup) : notBackup();
};

/** Every photo of data.json is in the ZIP and nothing else is. */
export const checkPhotos = (backup: Backup, inZip: Set<string>): void => {
  const used = backup.receipts.flatMap(({ photos }) => photos);
  if (used.length !== inZip.size || !used.every((name) => inZip.has(name))) notBackup();
};

export type ImportPlan = {
  /** In the backup. */
  receipts: number;
  added: BackupReceipt[];
  /** Already in the app, which keeps its own. */
  skipped: number;
  /** Added without a transcript: the queue sends them, and every send is paid. */
  paid: number;
};

/** Sent by the queue after the import. */
export const isPaid = ({ transcript, status }: BackupReceipt): boolean => transcript === null && status !== 'error';

export const planImport = (backup: Backup, existing: Set<string>): ImportPlan => {
  const added = backup.receipts.filter(({ id }) => !existing.has(id));
  return {
    receipts: backup.receipts.length,
    added,
    skipped: backup.receipts.length - added.length,
    paid: added.filter(isPaid).length,
  };
};

type ImportedStatus =
  | { status: 'pending' | 'error'; validation: null; error: string | null }
  | { status: 'done' | 'review'; validation: ValidateResult; error: string | null };

/** `today` is the local date. A transcribed receipt is never sent again on its own. */
export const importedStatus = (
  { transcript, status, error, confirmed }: BackupReceipt,
  today: string,
): ImportedStatus => {
  if (transcript === null) return { status: status === 'error' ? 'error' : 'pending', validation: null, error };
  const validation = validate(transcript, today);
  const countable = isCountable({ totalHalere: readHalere(transcript.celkem), currency: transcript.mena });
  return { status: confirmed && countable ? 'done' : statusOf(transcript, validation), validation, error };
};
