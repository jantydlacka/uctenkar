import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { uuid } from 'expo-modules-core';

import { createPhotos, shrunkSize } from './photos';

const directory = () => new Directory(Paths.document, 'photos');

export const photoFile = (name: string) => new File(directory(), name);

/** Resolves also when there is no such file; rejects when it may still be there. */
export const removePhotoFile = async (name: string): Promise<void> => {
  const file = photoFile(name);
  if (file.exists) file.delete();
};

export const createPhotoDirectory = () => directory().create({ intermediates: true, idempotent: true });

/** Loading already turns the photo by its EXIF orientation; the result has no EXIF. */
const shrink = async (name: string): Promise<string | null> => {
  const context = ImageManipulator.manipulate(photoFile(name).uri);
  try {
    const original = await context.renderAsync();
    const size = shrunkSize(original.width, original.height);
    original.release();
    if (!size) return null;
    const smaller = await context.resize(size).renderAsync();
    try {
      return (await smaller.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 })).uri;
    } finally {
      smaller.release();
    }
  } finally {
    context.release();
  }
};

export const { storePhoto, shrinkPhoto, readPhoto, deletePhoto } = createPhotos({
  newId: () => uuid.v4(),
  shrink,
  save: async (uri, name) => {
    createPhotoDirectory();
    await new File(uri).copy(photoFile(name));
  },
  readBytes: (name) => photoFile(name).bytes(),
  readBase64: (name) => photoFile(name).base64(),
  remove: async (name) => photoFile(name).delete(),
});

/** For showing the photo on a screen. */
export const photoUri = (name: string): string => photoFile(name).uri;
