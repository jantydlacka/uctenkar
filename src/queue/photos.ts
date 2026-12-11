export type PhotoDeps = {
  newId: () => string;
  /** Makes a temporary JPEG no larger than needed and returns its URI. */
  shrink: (uri: string) => Promise<string>;
  /** Copies a file among the stored photos; never overwrites one. */
  save: (uri: string, name: string) => Promise<void>;
  readBytes: (name: string) => Promise<Uint8Array>;
  readBase64: (name: string) => Promise<string>;
  remove: (name: string) => Promise<void>;
};

const LONGER_SIDE = 2000;

/** What to resize to, the other side follows; null when the photo is small enough. */
export const shrunkSize = (width: number, height: number): { width: number } | { height: number } | null => {
  if (Math.max(width, height) <= LONGER_SIDE) return null;
  return width >= height ? { width: LONGER_SIDE } : { height: LONGER_SIDE };
};

const startsLikeJpeg = (base64: string): boolean => base64.startsWith('/9j/');

const endsLikeJpeg = (bytes: Uint8Array): boolean =>
  bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;

export const createPhotos = ({ newId, shrink, save, readBytes, readBase64, remove }: PhotoDeps) => {
  const saveAsNew = async (uri: string): Promise<string> => {
    const name = `${newId()}.jpg`;
    await save(uri, name);
    return name;
  };

  /** Returns the file name. Throws only when not even the original can be stored. */
  const storePhoto = async (tempUri: string): Promise<string> => {
    try {
      const name = await saveAsNew(await shrink(tempUri));
      // The image library does not report a file cut off by a full disk.
      if (endsLikeJpeg(await readBytes(name))) return name;
    } catch {
      // The original is stored below.
    }
    return saveAsNew(tempUri);
  };

  /** Throws unless the file is a JPEG, the only format that is sent. */
  const readPhoto = async (name: string): Promise<string> => {
    const base64 = await readBase64(name);
    if (!startsLikeJpeg(base64)) throw new Error('Not a JPEG');
    return base64;
  };

  /** Never fails: a leftover file is harmless. */
  const deletePhoto = async (name: string): Promise<void> => {
    try {
      await remove(name);
    } catch {
      // Usually already gone.
    }
  };

  return { storePhoto, readPhoto, deletePhoto };
};
