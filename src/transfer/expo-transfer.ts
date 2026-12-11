import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import type { FileHandle } from 'expo-file-system';
import { uuid } from 'expo-modules-core';
import { shareAsync } from 'expo-sharing';

import { localDate } from '../core/localTime';
import type { Db } from '../data/db';
import { createPhotoDirectory, photoFile, removePhotoFile } from '../queue/expo-photos';
import type { Backups } from '../screens/session';
import { createTransfer } from './transfer';
import type { ZipSource } from './zip';

const ZIP_TYPES = ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'];
const EXPORT_PREFIX = 'utratnik-zaloha-';

const sourceOf = (handle: FileHandle): ZipSource => ({
  size: handle.size ?? 0,
  read: async (offset, length) => {
    handle.offset = offset;
    return handle.readBytes(length);
  },
});

const quietly = (action: () => void) => {
  try {
    action();
  } catch {
    // A leftover file in the cache is harmless.
  }
};

/** The share sheet may still read the last one, so they go only when a new export starts. */
const removeOldExports = () =>
  quietly(() => {
    for (const entry of new Directory(Paths.cache).list()) {
      if (entry instanceof File && entry.name.startsWith(EXPORT_PREFIX) && entry.name.endsWith('.zip')) {
        quietly(() => entry.delete());
      }
    }
  });

export const createBackups = (db: Db): Backups => {
  const transfer = createTransfer({
    db,
    today: () => localDate(new Date()),
    newId: () => uuid.v4(),
    readPhoto: (name) => photoFile(name).bytes(),
    writePhoto: async (name, bytes) => {
      createPhotoDirectory();
      const file = photoFile(name);
      file.create();
      file.write(bytes);
    },
    deletePhoto: removePhotoFile,
  });

  return {
    exportBackup: async (onProgress) => {
      removeOldExports();
      const file = new File(Paths.cache, `${EXPORT_PREFIX}${localDate(new Date())}.zip`);
      file.create();
      const handle = file.open(FileMode.WriteOnly);
      let receipts: number;
      try {
        ({ receipts } = await transfer.exportBackup((chunk) => handle.writeBytes(chunk), onProgress));
      } catch (error) {
        handle.close();
        quietly(() => file.delete());
        throw error;
      }
      handle.close();
      await shareAsync(file.uri, { mimeType: 'application/zip', dialogTitle: 'Uložit zálohu' });
      return receipts;
    },

    chooseBackup: async (onProgress) => {
      const picked = await getDocumentAsync({ type: ZIP_TYPES, copyToCacheDirectory: true });
      if (picked.canceled) return null;
      const file = new File(picked.assets[0].uri);
      let handle: FileHandle | null = null;
      const discard = () => {
        quietly(() => handle?.close());
        quietly(() => file.delete());
      };
      try {
        handle = file.open(FileMode.ReadOnly);
        const source = sourceOf(handle);
        const inspected = await transfer.inspectBackup(source, onProgress);
        return {
          plan: inspected.plan,
          importIt: (progress) => transfer.importBackup(source, inspected, progress).finally(discard),
          discard,
        };
      } catch (error) {
        discard();
        throw error;
      }
    },
  };
};
