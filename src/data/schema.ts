import type { Db } from './db';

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

// `ostatni` is a fallback; an older version remembered it for item names, which kept them there for good.
const VERSION_3 = [`DELETE FROM category_map WHERE category = 'ostatni'`];

const STEPS = [VERSION_1, VERSION_2, VERSION_3];

/** Its message is meant for the user. */
export class NewerDataError extends Error {
  constructor() {
    super('Data jsou z novější verze aplikace. Aktualizujte aplikaci.');
  }
}

export const migrate = (db: Db): Promise<void> =>
  db.tx(async (inside) => {
    const [{ user_version: version }] = await inside.all<{ user_version: number }>('PRAGMA user_version');
    if (version > SCHEMA_VERSION) throw new NewerDataError();
    if (version === SCHEMA_VERSION) return;
    for (const statements of STEPS.slice(version)) {
      for (const statement of statements) await inside.run(statement);
    }
    await inside.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
