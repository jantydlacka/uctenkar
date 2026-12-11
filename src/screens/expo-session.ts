import { fetch } from 'expo/fetch';
import { deleteItemAsync, getItemAsync, setItemAsync } from 'expo-secure-store';
import { AppState } from 'react-native';

import { checkKey, TIMEOUT_MS } from '../claude/client';
import { once } from '../core/once';
import { API_KEY, openApp } from '../queue/app';
import { createBackups } from '../transfer/expo-transfer';
import { createSession } from './session';
import type { Keys } from './session';

export const openSession = once(async () => {
  const app = await openApp();
  const keys: Keys = {
    load: () => getItemAsync(API_KEY),
    save: (key) => setItemAsync(API_KEY, key),
    remove: () => deleteItemAsync(API_KEY),
    check: (key) => checkKey(key, { fetch, timeoutMs: TIMEOUT_MS }),
  };
  const session = createSession(app, keys, createBackups(app.db));
  session.start();
  AppState.addEventListener('change', session.onAppState);
  return session;
});
