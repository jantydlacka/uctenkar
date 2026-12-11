import type { Db } from './db';
import { revalidateStored } from './receipts';

export const SCHEMA_VERSION = 3;

// Texts are as printed, but `date` is null when it is not possible. `taken_at` is local time without a zone.
// `seq` is the order of insertion, which decides what is a duplicate of what.
const VERSION_1 = [
  `CREATE TABLE receipt (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    previous_status TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    taken_at TEXT NOT NULL,
    date TEXT,
    time TEXT,
    shop TEXT,
    company_id TEXT,
    store TEXT,
    cash_desk TEXT,
    document TEXT,
    currency TEXT,
    total_halere INTEGER,
    document_discount_halere INTEGER NOT NULL DEFAULT 0,
    transcript TEXT,
    findings TEXT,
    error TEXT,
    duplicate_of TEXT,
    not_duplicate INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE photo (
    receipt_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    file TEXT NOT NULL,
    PRIMARY KEY (receipt_id, position)
  )`,
  `CREATE TABLE item (
    receipt_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    type TEXT NOT NULL,
    name TEXT,
    quantity TEXT,
    halere INTEGER,
    category TEXT NOT NULL,
    PRIMARY KEY (receipt_id, position)
  )`,
  `CREATE TABLE category_map (name TEXT NOT NULL PRIMARY KEY, category TEXT NOT NULL)`,
];

// Photo files an import is about to write; a name stays until the file is in a receipt or deleted.
const VERSION_2 = [`CREATE TABLE import_file (file TEXT NOT NULL PRIMARY KEY)`];

type Step = (db: Db, today: string) => Promise<void>;

const statements =
  (list: string[]): Step =>
  async (db) => {
    for (const statement of list) await db.run(statement);
  };

const STEPS: Step[] = [
  statements(VERSION_1),
  statements(VERSION_2),
  async (db, today) => {
    // `ostatni` is a fallback; an older version remembered it for item names, which kept them there for good.
    await db.run(`DELETE FROM category_map WHERE category = 'ostatni'`);
    // The checks changed; what a transcript was checked with is stored, so check it again. Free: nothing is sent.
    await revalidateStored(db, today);
  },
];

/** Its message is meant for the user. */
export class NewerDataError extends Error {
  constructor() {
    super('Data jsou z novější verze aplikace. Aktualizujte aplikaci.');
  }
}

/** `today` is the local date, for checking stored transcripts again. */
export const migrate = (db: Db, today: string): Promise<void> =>
  db.tx(async (inside) => {
    const [{ user_version: version }] = await inside.all<{ user_version: number }>('PRAGMA user_version');
    if (version > SCHEMA_VERSION) throw new NewerDataError();
    if (version === SCHEMA_VERSION) return;
    for (const step of STEPS.slice(version)) await step(inside, today);
    await inside.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
