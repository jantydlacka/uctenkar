export type LoadResult<T> = { ok: true; data: T } | { ok: false; error: unknown };

/** Returns a function after which nothing is published any more. */
export const startLoad = <T>(load: () => Promise<T>, publish: (result: LoadResult<T>) => void): (() => void) => {
  let stopped = false;
  load().then(
    (data) => {
      if (!stopped) publish({ ok: true, data });
    },
    (error: unknown) => {
      if (!stopped) publish({ ok: false, error });
    },
  );
  return () => {
    stopped = true;
  };
};
