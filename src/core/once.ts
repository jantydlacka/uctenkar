/** Calls `fn` only until it succeeds; every later call gets the same result. */
export const once = <T>(fn: () => Promise<T>): (() => Promise<T>) => {
  let result: Promise<T> | undefined;
  return () => {
    result ??= fn().catch((error: unknown) => {
      result = undefined;
      throw error;
    });
    return result;
  };
};
