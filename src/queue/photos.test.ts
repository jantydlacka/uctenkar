import { createPhotos, shrunkSize } from './photos';

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 0xff, 0xd9]);
const CUT_JPEG = JPEG.slice(0, 5);
const ORIGINAL = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 9, 9, 0xff, 0xd9]);
const HEIC = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);

/** `temporary` by URI, `stored` by name. Shrinking makes `small.jpg` from anything. */
const setUp = () => {
  const temporary = new Map([
    ['camera.jpg', ORIGINAL],
    ['small.jpg', JPEG],
  ]);
  const stored = new Map<string, Uint8Array>();
  let ids = 0;
  const load = (name: string) => {
    const bytes = stored.get(name);
    if (!bytes) throw new Error(`no file ${name}`);
    return bytes;
  };
  const deps = {
    newId: () => `id${++ids}`,
    shrink: jest.fn(async (_uri: string) => 'small.jpg'),
    save: jest.fn(async (uri: string, name: string) => {
      const bytes = temporary.get(uri);
      if (!bytes) throw new Error(`no file ${uri}`);
      if (stored.has(name)) throw new Error('already exists');
      stored.set(name, bytes);
    }),
    readBytes: async (name: string) => load(name),
    readBase64: async (name: string) => Buffer.from(load(name)).toString('base64'),
    remove: async (name: string) => {
      load(name);
      stored.delete(name);
    },
  };
  return { deps, temporary, stored, photos: createPhotos(deps) };
};

describe('shrunkSize', () => {
  it.each([
    [3000, 4000, { height: 2000 }],
    [4000, 3000, { width: 2000 }],
    [4000, 4000, { width: 2000 }],
    [500, 2001, { height: 2000 }],
    [2000, 2000, null],
    [1200, 800, null],
  ])('%d × %d', (width, height, size) => {
    expect(shrunkSize(width, height)).toEqual(size);
  });
});

describe('storePhoto', () => {
  it('stores the smaller photo', async () => {
    const { photos, stored, deps } = setUp();
    const name = await photos.storePhoto('camera.jpg');
    expect(name).toMatch(/\.jpg$/);
    expect(stored.get(name)).toBe(JPEG);
    expect(deps.shrink).toHaveBeenCalledWith('camera.jpg');
  });

  it('gives every photo its own name', async () => {
    const { photos } = setUp();
    expect(await photos.storePhoto('camera.jpg')).not.toBe(await photos.storePhoto('camera.jpg'));
  });

  it('stores the original when shrinking fails', async () => {
    const { photos, stored, deps } = setUp();
    deps.shrink.mockRejectedValue(new Error('out of memory'));
    expect(stored.get(await photos.storePhoto('camera.jpg'))).toBe(ORIGINAL);
  });

  it.each([
    ['cut off', CUT_JPEG],
    ['empty', new Uint8Array()],
  ])('stores the original when the smaller photo is %s', async (_, bytes) => {
    const { photos, stored, temporary } = setUp();
    temporary.set('small.jpg', bytes);
    expect(stored.get(await photos.storePhoto('camera.jpg'))).toBe(ORIGINAL);
  });

  it('stores the original when saving the smaller photo fails half way', async () => {
    const { photos, stored, deps } = setUp();
    deps.save.mockImplementationOnce(async (_, name) => {
      stored.set(name, CUT_JPEG);
      throw new Error('interrupted');
    });
    expect(stored.get(await photos.storePhoto('camera.jpg'))).toBe(ORIGINAL);
  });

  it('fails when nothing can be stored', async () => {
    const { photos, deps } = setUp();
    deps.save.mockRejectedValue(new Error('disk full'));
    await expect(photos.storePhoto('camera.jpg')).rejects.toThrow('disk full');
  });
});

describe('readPhoto', () => {
  it('reads a JPEG', async () => {
    const { photos, stored } = setUp();
    stored.set('a.jpg', JPEG);
    expect(await photos.readPhoto('a.jpg')).toBe(Buffer.from(JPEG).toString('base64'));
  });

  it.each([
    ['another format', HEIC],
    ['an empty file', new Uint8Array()],
  ])('refuses %s', async (_, bytes) => {
    const { photos, stored } = setUp();
    stored.set('a.jpg', bytes);
    await expect(photos.readPhoto('a.jpg')).rejects.toThrow();
  });

  it('refuses a missing file', async () => {
    await expect(setUp().photos.readPhoto('a.jpg')).rejects.toThrow();
  });
});

describe('deletePhoto', () => {
  it('deletes the file and does not mind a missing one', async () => {
    const { photos, stored } = setUp();
    stored.set('a.jpg', JPEG);
    await photos.deletePhoto('a.jpg');
    expect(stored.size).toBe(0);
    await photos.deletePhoto('a.jpg');
  });
});
