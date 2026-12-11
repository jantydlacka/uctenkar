import Database from 'better-sqlite3';

import { createDb } from './db';
import type { Db, Queries } from './db';
import { migrate } from './schema';

/** In-memory database without any tables. Async calls really yield, so interleaving can be tested. */
export const openEmptyTestDb = (): Db => {
  const sqlite = new Database(':memory:');
  const queries: Queries = {
    run: async (sql, params = []) => {
      await Promise.resolve();
      sqlite.prepare(sql).run(...params);
    },
    all: async <T>(sql: string, params: (string | number | null)[] = []) => {
      await Promise.resolve();
      return sqlite.prepare(sql).all(...params) as T[];
    },
  };
  return createDb({
    ...queries,
    transaction: async (fn) => {
      await queries.run('BEGIN');
      try {
        const result = await fn(queries);
        await queries.run('COMMIT');
        return result;
      } catch (error) {
        await queries.run('ROLLBACK');
        throw error;
      }
    },
  });
};

export const openTestDb = async (): Promise<Db> => {
  const db = openEmptyTestDb();
  await migrate(db);
  return db;
};
