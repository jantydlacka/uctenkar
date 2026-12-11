import { fetch } from 'expo/fetch';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { uuid } from 'expo-modules-core';
import { getItemAsync } from 'expo-secure-store';

import { TIMEOUT_MS, transcribe } from '../claude/client';
import { localDate } from '../core/localTime';
import { once } from '../core/once';
import { openDb } from '../data/expo-db';
import { resetInterrupted } from '../data/receipts';
import { removeUnusedImportFiles } from '../transfer/transfer';
import { createCamera } from './camera';
import { launch, listCameraFiles, marker, readCameraFile, removeCameraFile } from './expo-camera';
import { deletePhoto, photoUri, readPhoto, removePhotoFile, shrinkPhoto, storePhoto } from './expo-photos';
import { createQueue } from './queue';
import { createWake } from './wake';

/** Where SecureStore keeps the API key. */
export const API_KEY = 'anthropic-api-key';

const KEEP_AWAKE_TAG = 'queue';

/** Everything the screens need; they call `wake` at the start and on every return to the foreground. */
export const openApp = once(async () => {
  const db = await openDb();
  await removeUnusedImportFiles({ db, deletePhoto: removePhotoFile });
  const { run, subscribe } = createQueue({
    db,
    readPhoto,
    shrinkPhoto,
    deletePhoto,
    transcribe: (photosBase64, apiKey) => transcribe(photosBase64, apiKey, { fetch, timeoutMs: TIMEOUT_MS }),
    getApiKey: () => getItemAsync(API_KEY),
    today: () => localDate(new Date()),
    keepAwake: {
      on: () => activateKeepAwakeAsync(KEEP_AWAKE_TAG),
      off: () => deactivateKeepAwake(KEEP_AWAKE_TAG),
    },
  });
  const { takePhoto, rescuePhoto } = createCamera({
    db,
    launch,
    listCameraFiles,
    readCameraFile,
    removeCameraFile,
    storePhoto,
    marker,
    newId: () => uuid.v4(),
    now: () => Date.now(),
  });
  const wake = createWake({ resetInterrupted: () => resetInterrupted(db), rescuePhoto, run });
  return { db, wake, subscribe, takePhoto, deletePhoto, photoUri };
});
