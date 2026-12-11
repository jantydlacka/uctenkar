import { makeItem, makeReceipt, TODAY } from '../core/testReceipt';
import { migrate, NewerDataError, SCHEMA_VERSION } from './schema';
import { openEmptyTestDb, openTestDb } from './test-db';

const names = async (db: ReturnType<typeof openEmptyTestDb>) =>
  (await db.all<{ name: string }>('SELECT name FROM t ORDER BY name')).map((row) => row.name);

const insert = 'INSERT INTO t (name) VALUES (?)';

const openTable = async () => {
  const db = openEmptyTestDb();
  await db.run('CREATE TABLE t (name TEXT)');
  return db;
};

describe('db', () => {
  it('a failed transaction leaves nothing behind and the next one works', async () => {
    const db = await openTable();
    await expect(
      db.tx(async (inside) => {
        await inside.run(insert, ['lost']);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.tx(async (inside) => inside.run(insert, ['kept']).then(() => 'result'))).toBe('result');
    expect(await names(db)).toEqual(['kept']);
  });

  it('a write outside does not fall into a transaction that fails', async () => {
    const db = await openTable();
    const failing = db.tx(async (inside) => {
      await inside.run(insert, ['lost']);
      await inside.all('SELECT 1');
      throw new Error('boom');
    });
    const outside = db.run(insert, ['kept']);
    await expect(failing).rejects.toThrow('boom');
    await outside;
    expect(await names(db)).toEqual(['kept']);
  });

  it('two transactions at once both happen', async () => {
    const db = await openTable();
    const write = (name: string) => db.tx(async (inside) => inside.run(insert, [name]));
    await Promise.all([write('a'), write('b')]);
    expect(await names(db)).toEqual(['a', 'b']);
  });

  it('a nested transaction joins the outer one', async () => {
    const db = await openTable();
    await expect(
      db.tx(async (outer) => {
        await outer.tx((inner) => inner.run(insert, ['lost']));
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await names(db)).toEqual([]);
  });

  it('a failed query does not block the ones after it', async () => {
    const db = await openTable();
    await expect(db.run('nonsense')).rejects.toThrow();
    await db.run(insert, ['a']);
    expect(await names(db)).toEqual(['a']);
  });
});

describe('migrate', () => {
  const version = async (db: ReturnType<typeof openEmptyTestDb>) =>
    (await db.all<{ user_version: number }>('PRAGMA user_version'))[0].user_version;

  it('creates the tables once, also when called twice at the same time', async () => {
    const db = openEmptyTestDb();
    await Promise.all([migrate(db, TODAY), migrate(db, TODAY)]);
    expect(await version(db)).toBe(SCHEMA_VERSION);
  });

  it('keeps existing data', async () => {
    const db = await openTestDb();
    await db.run("INSERT INTO receipt (id, status, taken_at) VALUES ('a', 'draft', '2026-03-14T10:00:00')");
    await migrate(db, TODAY);
    expect(await db.all('SELECT id FROM receipt')).toEqual([{ id: 'a' }]);
  });

  /** A database of the current schema, pretending to be of an older version. */
  const olderDb = async (older: number) => {
    const db = await openTestDb();
    await db.run(`PRAGMA user_version = ${older}`);
    return db;
  };

  it('adds the list of files being imported to a database of the first version', async () => {
    const db = await olderDb(1);
    await db.run('DROP TABLE import_file');
    await db.run("INSERT INTO receipt (id, status, taken_at) VALUES ('a', 'draft', '2026-03-14T10:00:00')");
    await migrate(db, TODAY);
    expect(await version(db)).toBe(SCHEMA_VERSION);
    expect(await db.all('SELECT id FROM receipt')).toEqual([{ id: 'a' }]);
    expect(await db.all('SELECT file FROM import_file')).toEqual([]);
  });

  it('forgets names mapped to ostatni, keeps the other names and the items', async () => {
    const db = await olderDb(2);
    await db.run("INSERT INTO category_map (name, category) VALUES ('SHOES', 'ostatni'), ('SOAP', 'drogerie')");
    await db.run(
      "INSERT INTO item (receipt_id, position, type, name, halere, category) VALUES ('a', 1, 'zbozi', 'SHOES', 100, 'ostatni')",
    );
    await migrate(db, TODAY);
    expect(await db.all('SELECT name, category FROM category_map')).toEqual([{ name: 'SOAP', category: 'drogerie' }]);
    expect(await db.all('SELECT category FROM item')).toEqual([{ category: 'ostatni' }]);
  });

  it('checks stored transcripts again, changing only what was found and skipped', async () => {
    const db = await olderDb(2);
    const transcript = makeReceipt({
      polozky: [makeItem({ mnozstvi: null, cena_za_jednotku: null })],
      dph_rekapitulace: [{ sazba: 12, zaklad: null, dph: '3.21', celkem: '30.00' }],
    });
    const before = { findings: [], skipped: ['cena_radku', 'dph_radek'] };
    await db.run(
      `INSERT INTO receipt (id, status, attempts, taken_at, total_halere, transcript, findings, error)
       VALUES ('a', 'review', 2, '2026-03-14T10:00:00', 3000, ?, ?, 'Přepis byl přerušen.'),
         ('broken', 'done', 0, '2026-03-14T10:00:00', 100, '{', ?, NULL),
         ('odd', 'done', 0, '2026-03-14T10:00:00', 100, '{}', ?, NULL),
         ('waiting', 'pending', 0, '2026-03-14T10:00:00', NULL, NULL, NULL, NULL)`,
      [JSON.stringify(transcript), JSON.stringify(before), JSON.stringify(before), JSON.stringify(before)],
    );
    const rest = 'id, status, attempts, taken_at, total_halere, transcript, error';
    const kept = await db.all(`SELECT ${rest} FROM receipt ORDER BY id`);
    await migrate(db, TODAY);
    expect(await version(db)).toBe(SCHEMA_VERSION);
    expect(await db.all(`SELECT ${rest} FROM receipt ORDER BY id`)).toEqual(kept);
    expect(await db.all('SELECT id, findings FROM receipt ORDER BY id')).toEqual([
      { id: 'a', findings: JSON.stringify({ findings: [], skipped: ['dph_radek'] }) },
      { id: 'broken', findings: JSON.stringify(before) },
      { id: 'odd', findings: JSON.stringify(before) },
      { id: 'waiting', findings: null },
    ]);
  });

  it('refuses a database from a newer app and does not touch it', async () => {
    const db = openEmptyTestDb();
    await db.run(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    await expect(migrate(db, TODAY)).rejects.toBeInstanceOf(NewerDataError);
    expect(await version(db)).toBe(SCHEMA_VERSION + 1);
    expect(await db.all("SELECT name FROM sqlite_master WHERE type = 'table'")).toEqual([]);
  });
});
