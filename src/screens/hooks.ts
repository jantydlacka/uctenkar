import { useFocusEffect } from 'expo-router';
import { createContext, use, useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { startLoad } from './load';
import type { LoadResult } from './load';
import type { Session, SessionState } from './session';

export const SessionContext = createContext<Session | null>(null);

export const useSession = (): Session => {
  const session = use(SessionContext);
  if (!session) throw new Error('No session');
  return session;
};

export const useSessionState = (): SessionState => {
  const { subscribe, getState } = useSession();
  return useSyncExternalStore(subscribe, getState);
};

/** Whether buttons have to wait for a running action or for the camera. */
export const useOccupied = (): boolean => {
  const { busy, photographing } = useSessionState();
  return busy || photographing;
};

/** `result` is null until the opening ends. */
export const useOpening = (open: () => Promise<Session>) => {
  const [result, setResult] = useState<LoadResult<Session> | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => startLoad(open, setResult), [open, attempt]);
  const retry = () => {
    setResult(null);
    setAttempt(attempt + 1);
  };
  return { result, retry };
};

/**
 * Loads on focus, when the data may have changed and when `load` changes, so `load` must be memoized.
 * The last data stay until new ones come; `failed` is about the last load.
 * `settling`: the data may be from before the last action, so their buttons must wait.
 */
export const useLoaded = <T>(load: () => Promise<T>) => {
  const { revision, actionRevision } = useSessionState();
  const [loaded, setLoaded] = useState<{ data?: T; failed: boolean; revision: number }>({
    failed: false,
    revision: -1,
  });
  const [attempt, setAttempt] = useState(0);
  useFocusEffect(
    useCallback(
      () =>
        startLoad(load, (result) =>
          setLoaded(({ data }) =>
            result.ok ? { data: result.data, failed: false, revision } : { data, failed: true, revision },
          ),
        ),
      // eslint-disable-next-line react-hooks/exhaustive-deps -- a new revision or attempt means a new load
      [load, revision, attempt],
    ),
  );
  const { data, failed } = loaded;
  return {
    data,
    failed,
    settling: loaded.revision < actionRevision,
    reload: () => setAttempt((count) => count + 1),
  };
};
