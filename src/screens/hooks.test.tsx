import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import { SessionContext, useLoaded } from './hooks';
import type { Session } from './session';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});

declare const global: { IS_REACT_ACT_ENVIRONMENT: boolean };
global.IS_REACT_ACT_ENVIRONMENT = true;

type Loaded = { data?: string; failed: boolean; settling: boolean; reload: () => void };

const setUp = () => {
  let state = { revision: 0, actionRevision: 0 };
  let listener = () => undefined as void;
  const session = {
    getState: () => state,
    subscribe: (next: () => void) => {
      listener = next;
      return () => undefined;
    },
  } as unknown as Session;
  const pending: { resolve: (data: string) => void; reject: (error: Error) => void }[] = [];
  const load = jest.fn(() => new Promise<string>((resolve, reject) => pending.push({ resolve, reject })));
  const seen: { current: Loaded | null } = { current: null };
  const Screen = () => {
    seen.current = useLoaded(load);
    return null;
  };
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(
      <SessionContext value={session}>
        <Screen />
      </SessionContext>,
    );
  });
  const changeData = () =>
    act(() => {
      state = { ...state, revision: state.revision + 1 };
      listener();
    });
  const endAction = () =>
    act(() => {
      state = { revision: state.revision + 1, actionRevision: state.revision + 1 };
      listener();
    });
  return { seen, load, pending, changeData, endAction, unmount: () => act(() => renderer?.unmount()) };
};

describe('useLoaded', () => {
  it('a slow older load does not overwrite a newer one', async () => {
    const { seen, pending, changeData } = setUp();
    changeData();
    await act(async () => pending[1].resolve('new'));
    await act(async () => pending[0].resolve('old'));
    expect(seen.current).toMatchObject({ data: 'new', failed: false });
  });

  it('keeps the data while loading again and after a failure, which the next load clears', async () => {
    const { seen, pending, changeData } = setUp();
    await act(async () => pending[0].resolve('first'));
    changeData();
    expect(seen.current).toMatchObject({ data: 'first', failed: false });
    await act(async () => pending[1].reject(new Error('x')));
    expect(seen.current).toMatchObject({ data: 'first', failed: true });
    act(() => seen.current?.reload());
    await act(async () => pending[2].resolve('second'));
    expect(seen.current).toMatchObject({ data: 'second', failed: false });
  });

  it('after an action is settling until the next load ends, also with a failure', async () => {
    const { seen, pending, changeData, endAction } = setUp();
    expect(seen.current?.settling).toBe(true);
    await act(async () => pending[0].resolve('first'));
    expect(seen.current?.settling).toBe(false);
    changeData();
    expect(seen.current?.settling).toBe(false);
    endAction();
    expect(seen.current?.settling).toBe(true);
    await act(async () => pending[1].resolve('stopped'));
    expect(seen.current?.settling).toBe(true);
    await act(async () => pending[2].reject(new Error('x')));
    expect(seen.current).toMatchObject({ data: 'first', failed: true, settling: false });
  });

  it('sets nothing after it is gone', async () => {
    const error = jest.spyOn(console, 'error');
    const { seen, pending, unmount } = setUp();
    unmount();
    await act(async () => pending[0].resolve('late'));
    expect(seen.current?.data).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
