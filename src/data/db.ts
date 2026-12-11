export type SqlValue = string | number | null;

export type Queries = {
  run: (sql: string, params?: SqlValue[]) => Promise<void>;
  all: <T>(sql: string, params?: SqlValue[]) => Promise<T[]>;
};

export type Db = Queries & {
  /** Inside, use only the given `db`: waiting there for the outer one never ends. */
  tx: <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
};

/** What a SQLite driver provides. */
export type Connection = Queries & {
  transaction: <T>(fn: (inside: Queries) => Promise<T>) => Promise<T>;
};

const insideTransaction = (queries: Queries): Db => {
  const db: Db = { ...queries, tx: (fn) => fn(db) };
  return db;
};

/**
 * Runs one operation at a time. Otherwise a query awaited elsewhere would land inside a running
 * transaction, or fail on its lock.
 */
export const createDb = (connection: Connection): Db => {
  let last: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = last.then(operation);
    last = result.catch(() => undefined);
    return result;
  };
  return {
    run: (sql, params) => enqueue(() => connection.run(sql, params)),
    all: <T>(sql: string, params?: SqlValue[]) => enqueue(() => connection.all<T>(sql, params)),
    tx: (fn) => enqueue(() => connection.transaction((inside) => fn(insideTransaction(inside)))),
  };
};
