import { fetch } from 'expo/fetch';
import { File, Paths } from 'expo-file-system';
import { getPendingResultAsync, launchCameraAsync } from 'expo-image-picker';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { uuid } from 'expo-modules-core';
import { getItemAsync } from 'expo-secure-store';

import { TIMEOUT_MS, transcribe } from '../claude/client';
import { localDate, localDateTime } from '../core/localTime';
import { once } from '../core/once';
import { openDb } from '../data/expo-db';
import { resetInterrupted } from '../data/receipts';
import { createCamera } from './camera';
import { deletePhoto, photoUri, readPhoto, storePhoto } from './expo-photos';
import { createQueue } from './queue';
import { createWake } from './wake';

/** Where SecureStore keeps the API key. */
export const API_KEY = 'anthropic-api-key';

const KEEP_AWAKE_TAG = 'queue';

const cameraTarget = () => new File(Paths.document, 'camera-target.txt');

/** Everything the screens need; they call `wake` at the start and on every return to the foreground. */
export const openApp = once(async () => {
  const db = await openDb();
  const { run, subscribe } = createQueue({
    db,
    readPhoto,
    transcribe: (photosBase64, apiKey) => transcribe(photosBase64, apiKey, { fetch, timeoutMs: TIMEOUT_MS }),
    getApiKey: () => getItemAsync(API_KEY),
    today: () => localDate(new Date()),
    keepAwake: {
      on: () => activateKeepAwakeAsync(KEEP_AWAKE_TAG),
      off: () => deactivateKeepAwake(KEEP_AWAKE_TAG),
    },
  });
  const { takePhoto, recoverPhoto } = createCamera({
    db,
    // Full quality hands over the original file; lower ones compress the photo twice.
    launch: () => launchCameraAsync({ mediaTypes: ['images'], quality: 1 }),
    takePendingResult: getPendingResultAsync,
    storePhoto,
    target: {
      save: async (draftId) => cameraTarget().write(draftId ?? ''),
      load: async () => (cameraTarget().exists && (await cameraTarget().text())) || null,
    },
    newId: () => uuid.v4(),
    now: () => localDateTime(new Date()),
  });
  const wake = createWake({ resetInterrupted: () => resetInterrupted(db), recoverPhoto, run });
  return { db, wake, subscribe, takePhoto, deletePhoto, photoUri };
});
