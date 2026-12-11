import { getDocumentAsync } from 'expo-document-picker';
import { File, FileMode, Paths } from 'expo-file-system';
import type { FileHandle } from 'expo-file-system';
import { uuid } from 'expo-modules-core';
import { shareAsync } from 'expo-sharing';

import { localDate } from '../core/localTime';
import type { Db } from '../data/db';
import { createPhotoDirectory, deletePhoto, photoFile } from '../queue/expo-photos';
import type { Backups } from '../screens/session';
import { createTransfer } from './transfer';
import type { ZipSource } from './zip';

const ZIP_TYPES = ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'];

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
    deletePhoto,
  });

  return {
    exportBackup: async (onProgress) => {
      const file = new File(Paths.cache, `utratnik-zaloha-${localDate(new Date())}.zip`);
      quietly(() => file.delete());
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
      const handle = file.open(FileMode.ReadOnly);
      const discard = () => {
        quietly(() => handle.close());
        quietly(() => file.delete());
      };
      try {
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
