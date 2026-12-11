import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { uuid } from 'expo-modules-core';

import { createPhotos, shrunkSize } from './photos';

const directory = () => new Directory(Paths.document, 'photos');
const photoFile = (name: string) => new File(directory(), name);

/** Loading already turns the photo by its EXIF orientation; the result has no EXIF. */
const shrink = async (uri: string): Promise<string> => {
  const context = ImageManipulator.manipulate(uri);
  try {
    let image = await context.renderAsync();
    const size = shrunkSize(image.width, image.height);
    if (size) {
      image.release();
      image = await context.resize(size).renderAsync();
    }
    try {
      return (await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 })).uri;
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
};

export const { storePhoto, readPhoto, deletePhoto } = createPhotos({
  newId: () => uuid.v4(),
  shrink,
  save: async (uri, name) => {
    directory().create({ intermediates: true, idempotent: true });
    await new File(uri).copy(photoFile(name));
  },
  readBytes: (name) => photoFile(name).bytes(),
  readBase64: (name) => photoFile(name).base64(),
  remove: async (name) => photoFile(name).delete(),
});

/** For showing the photo on a screen. */
export const photoUri = (name: string): string => photoFile(name).uri;
