import { openDatabaseAsync } from 'expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';

import { localDate } from '../core/localTime';
import { once } from '../core/once';
import { createDb } from './db';
import type { Db, Queries } from './db';
import { migrate } from './schema';

const toQueries = (sqlite: SQLiteDatabase): Queries => ({
  run: async (sql, params = []) => {
    await sqlite.runAsync(sql, params);
  },
  all: (sql, params = []) => sqlite.getAllAsync(sql, params),
});

const open = async (): Promise<Db> => {
  const sqlite = await openDatabaseAsync('uctenkar.db');
  const db = createDb({
    ...toQueries(sqlite),
    transaction: async <T>(fn: (inside: Queries) => Promise<T>) => {
      let result: { value: T } | undefined;
      // The transaction has its own connection, so connection settings (PRAGMA) do not carry over.
      await sqlite.withExclusiveTransactionAsync(async (transaction) => {
        result = { value: await fn(toQueries(transaction)) };
      });
      if (!result) throw new Error('The transaction did not run');
      return result.value;
    },
  });
  await migrate(db, localDate(new Date()));
  return db;
};

/** Always the same database: only one `Db` may queue the operations. */
export const openDb = once(open);
