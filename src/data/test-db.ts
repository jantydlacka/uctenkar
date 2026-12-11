import Database from 'better-sqlite3';

import { createDb } from './db';
import type { Db, Queries } from './db';
import { TODAY } from '../core/testReceipt';
import { migrate } from './schema';

// better-sqlite3 errors may come from the realm of another test file, where `toThrow` does not accept them.
const withOwnErrors = <T>(query: () => T): T => {
  try {
    return query();
  } catch (error) {
    throw new Error((error as { message: string }).message);
  }
};

/** In-memory database without any tables. Async calls really yield, so interleaving can be tested. */
export const openEmptyTestDb = (): Db => {
  const sqlite = new Database(':memory:');
  const queries: Queries = {
    run: async (sql, params = []) => {
      await Promise.resolve();
      withOwnErrors(() => sqlite.prepare(sql).run(...params));
    },
    all: async <T>(sql: string, params: (string | number | null)[] = []) => {
      await Promise.resolve();
      return withOwnErrors(() => sqlite.prepare(sql).all(...params) as T[]);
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
  await migrate(db, TODAY);
  return db;
};
