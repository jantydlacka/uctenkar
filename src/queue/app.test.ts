import type { TranscribeResult } from '../claude/client';
import { makeReceipt } from '../core/testReceipt';
import type { Db } from '../data/db';
import { addPhoto, claimNext, createDraft, finishDraft, getReceipt, listDrafts } from '../data/receipts';
import { openTestDb } from '../data/test-db';

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 0xff, 0xd9]);
const JPEG_BASE64 = Buffer.from(JPEG).toString('base64');

const mockOpenDb = jest.fn<Promise<Db>, []>();
const mockTranscribe = jest.fn<Promise<TranscribeResult>, unknown[]>();
const mockGetItem = jest.fn<Promise<string | null>, [string]>();
const mockLaunch = jest.fn();
const mockDisk = new Map<string, Uint8Array>();
const mockUndeletable = new Set<string>();
const mockImage = { width: 100, height: 100 };

jest.mock('../data/expo-db', () => ({ openDb: () => mockOpenDb() }));
jest.mock('../claude/client', () => ({
  ...jest.requireActual('../claude/client'),
  transcribe: (...args: unknown[]) => mockTranscribe(...args),
}));
jest.mock('expo/fetch', () => ({ fetch: 'the fetch of Expo' }));
jest.mock('expo-modules-core', () => {
  let ids = 0;
  return { ...jest.requireActual('expo-modules-core'), uuid: { v4: () => `uuid${++ids}` } };
});
jest.mock('expo-secure-store', () => ({ getItemAsync: (key: string) => mockGetItem(key) }));
jest.mock('expo-image-picker', () => ({ launchCameraAsync: (options: unknown) => mockLaunch(options) }));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: async () => undefined,
  deactivateKeepAwake: async () => undefined,
}));
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: () => {
      const context = {
        renderAsync: async () => ({
          ...mockImage,
          release: () => undefined,
          saveAsync: async () => ({ uri: 'cache/small.jpg' }),
        }),
        resize: () => context,
        release: () => undefined,
      };
      return context;
    },
  },
}));
jest.mock('expo-file-system', () => {
  const join = (parts: (string | { uri: string })[]) =>
    parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/');
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get name() {
      return this.uri.split('/').pop();
    }
    get exists() {
      return mockDisk.has(this.uri);
    }
    get size() {
      return mockDisk.get(this.uri)?.length ?? 0;
    }
    get lastModified() {
      return Date.now() + 1000;
    }
    read() {
      const bytes = mockDisk.get(this.uri);
      if (!bytes) throw new Error(`no file ${this.uri}`);
      return bytes;
    }
    async bytes() {
      return this.read();
    }
    async base64() {
      return Buffer.from(this.read()).toString('base64');
    }
    async text() {
      return Buffer.from(this.read()).toString();
    }
    write(text: string) {
      mockDisk.set(this.uri, Buffer.from(text));
    }
    async copy(target: File) {
      mockDisk.set(target.uri, this.read());
    }
    delete() {
      this.read();
      if (mockUndeletable.has(this.uri)) throw new Error(`cannot delete ${this.uri}`);
      mockDisk.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get exists() {
      return this.list().length > 0;
    }
    create() {}
    list() {
      return [...mockDisk.keys()].filter((uri) => uri.startsWith(`${this.uri}/`)).map((uri) => new File(uri));
    }
  }
  return { File, Directory, Paths: { document: { uri: 'documents' }, cache: { uri: 'cache' } } };
});

const PHOTO = 'documents/photos/a.jpg';
const MARKER = 'documents/camera.json';

let db: Db;
beforeEach(async () => {
  jest.resetModules();
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
  db = await openTestDb();
  mockOpenDb.mockReset().mockImplementation(async () => db);
  mockTranscribe.mockReset().mockResolvedValue({ ok: true, transcript: makeReceipt() });
  mockGetItem.mockReset().mockResolvedValue('key');
  mockLaunch.mockReset().mockResolvedValue({ canceled: false, assets: [{ uri: 'cache/ImagePicker/x.jpeg' }] });
  mockDisk.clear();
  mockUndeletable.clear();
  mockDisk.set(PHOTO, JPEG);
  Object.assign(mockImage, { width: 100, height: 100 });
});
afterEach(() => {
  jest.useRealTimers();
});

/** The module again, as after the start of the process. */
const loadApp = async () => jest.requireActual<typeof import('./app')>('./app').openApp;

const addPending = async () => {
  await createDraft(db, 'a', '2026-03-20T12:00:00');
  await addPhoto(db, 'a', 'a.jpg');
  await finishDraft(db, 'a');
};

const untilQuiet = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise(setImmediate);
};

describe('openApp', () => {
  it('opened and woken twice during a transcription sends the receipt once', async () => {
    await addPending();
    mockTranscribe.mockReturnValue(new Promise(() => undefined));
    const openApp = await loadApp();
    await (await openApp()).wake();
    await untilQuiet();
    await (await openApp()).wake();
    await untilQuiet();
    expect(mockTranscribe).toHaveBeenCalledTimes(1);
    expect((await getReceipt(db, 'a'))?.status).toBe('processing');
  });

  it('tries again after the database could not be opened', async () => {
    const openApp = await loadApp();
    mockOpenDb.mockRejectedValueOnce(new Error('no database'));
    await expect(openApp()).rejects.toThrow('no database');
    expect(await openApp()).toBe(await openApp());
  });

  it('deletes at the start the photos an interrupted import left, and keeps those a receipt has', async () => {
    await addPending();
    await db.run("INSERT INTO import_file (file) VALUES ('a.jpg'), ('left.jpg'), ('never-written.jpg')");
    mockDisk.set('documents/photos/left.jpg', JPEG);
    await (await loadApp())();
    expect([...mockDisk.keys()]).toEqual([PHOTO]);
    expect(await db.all('SELECT file FROM import_file')).toEqual([]);
    expect(mockTranscribe).not.toHaveBeenCalled();
  });

  it('starts and sends although a photo an import left cannot be deleted, and cleans up the others', async () => {
    await addPending();
    await db.run("INSERT INTO import_file (file) VALUES ('a.jpg'), ('first.jpg'), ('second.jpg'), ('third.jpg')");
    for (const name of ['first', 'second', 'third']) mockDisk.set(`documents/photos/${name}.jpg`, JPEG);
    mockUndeletable.add('documents/photos/first.jpg');
    const { wake } = await (await loadApp())();
    expect([...mockDisk.keys()].sort()).toEqual([PHOTO, 'documents/photos/first.jpg']);
    expect(await db.all('SELECT file FROM import_file')).toEqual([{ file: 'first.jpg' }]);
    await wake();
    await untilQuiet();
    expect(mockTranscribe).toHaveBeenCalledTimes(1);
    expect((await getReceipt(db, 'a'))?.status).toBe('done');
  });

  it('starts although no photo an import left can be deleted, and keeps them for the next start', async () => {
    await addPending();
    await db.run("INSERT INTO import_file (file) VALUES ('first.jpg'), ('second.jpg')");
    for (const name of ['first', 'second']) {
      mockDisk.set(`documents/photos/${name}.jpg`, JPEG);
      mockUndeletable.add(`documents/photos/${name}.jpg`);
    }
    const { wake } = await (await loadApp())();
    expect(await db.all('SELECT file FROM import_file ORDER BY file')).toEqual([
      { file: 'first.jpg' },
      { file: 'second.jpg' },
    ]);
    await wake();
    await untilQuiet();
    expect(mockTranscribe).toHaveBeenCalledTimes(1);
    mockUndeletable.clear();
    jest.resetModules();
    await (await loadApp())();
    expect([...mockDisk.keys()]).toEqual([PHOTO]);
    expect(await db.all('SELECT file FROM import_file')).toEqual([]);
  });

  it('resets a receipt interrupted before the start', async () => {
    await addPending();
    await claimNext(db, []);
    await (await (await loadApp())()).wake();
    await untilQuiet();
    expect((await getReceipt(db, 'a'))?.status).toBe('done');
  });

  it('sends the photo with the key, through the fetch of Expo, for five minutes at most', async () => {
    await addPending();
    mockDisk.set('cache/small.jpg', Uint8Array.from([0xff, 0xd8, 0xff, 9, 0xff, 0xd9]));
    const states: boolean[] = [];
    const { subscribe, wake } = await (await loadApp())();
    subscribe(({ running }) => states.push(running));
    await wake();
    await untilQuiet();
    expect(mockTranscribe.mock.calls).toEqual([
      [[JPEG_BASE64], 'key', { fetch: 'the fetch of Expo', timeoutMs: 300_000 }],
    ]);
    expect(mockGetItem).toHaveBeenCalledWith('anthropic-api-key');
    expect(states).toEqual([false, true, true, false]);
  });

  it('shrinks a large photo before sending it', async () => {
    await addPending();
    Object.assign(mockImage, { width: 3000, height: 4000 });
    const small = Uint8Array.from([0xff, 0xd8, 0xff, 9, 9, 9, 0xff, 0xd9]);
    mockDisk.set('cache/small.jpg', small);
    const { wake, photoUri } = await (await loadApp())();
    await wake();
    await untilQuiet();
    expect(mockTranscribe.mock.calls[0][0]).toEqual([Buffer.from(small).toString('base64')]);
    const [file] = (await getReceipt(db, 'a'))?.files ?? [];
    expect(mockDisk.get(photoUri(file))).toBe(small);
    expect(mockDisk.has(PHOTO)).toBe(false);
  });

  it('after midnight in Prague a receipt of the new day is not from the future', async () => {
    jest.setSystemTime(new Date('2026-06-30T22:30:00Z'));
    mockTranscribe.mockResolvedValue({ ok: true, transcript: makeReceipt({ datum: '2026-07-01' }) });
    await addPending();
    await (await (await loadApp())()).wake();
    await untilQuiet();
    expect(await getReceipt(db, 'a')).toMatchObject({ status: 'done', date: '2026-07-01' });
  });
});

describe('camera of the app', () => {
  it('stores the original photo, taken late in the evening in Prague', async () => {
    jest.setSystemTime(new Date('2026-06-30T21:30:00Z'));
    mockDisk.set('cache/ImagePicker/x.jpeg', JPEG);
    const { takePhoto, photoUri } = await (await loadApp())();
    const photographed = await takePhoto(null);
    const [draft] = await listDrafts(db);
    expect(photographed).toEqual({ draftId: draft.id, rescued: false });
    expect(draft).toEqual({ id: draft.id, takenAt: '2026-06-30T23:30:00', files: [expect.any(String)] });
    expect(mockDisk.get(photoUri(draft.files[0]))).toBe(JPEG);
    expect(mockDisk.has(MARKER)).toBe(false);
    expect(mockDisk.has('cache/ImagePicker/x.jpeg')).toBe(false);
    expect(mockLaunch).toHaveBeenCalledWith({ mediaTypes: ['images'], quality: 1 });
  });

  it('a photo taken before the app was killed is rescued at the next start', async () => {
    mockLaunch.mockReturnValue(new Promise(() => undefined));
    void (await (await loadApp())()).takePhoto(null);
    await untilQuiet();
    expect(mockDisk.has(MARKER)).toBe(true);
    mockDisk.set('cache/ImagePicker/x.jpeg', JPEG);
    jest.resetModules();
    expect(await (await (await loadApp())()).wake()).toEqual({ message: null, unsaved: null });
    expect(await listDrafts(db)).toMatchObject([{ files: [expect.any(String)] }]);
    expect(mockDisk.has(MARKER)).toBe(false);
  });

  it('a photo of an earlier launch is not rescued', async () => {
    mockDisk.set('cache/ImagePicker/earlier.jpeg', JPEG);
    mockLaunch.mockReturnValue(new Promise(() => undefined));
    void (await (await loadApp())()).takePhoto(null);
    await untilQuiet();
    jest.resetModules();
    expect(await (await (await loadApp())()).wake()).toEqual({
      message: 'Poslední fotka se neuložila. Vyfoťte ji prosím znovu.',
      unsaved: null,
    });
    expect(await listDrafts(db)).toEqual([]);
  });

  it.each(['', '{', 'null', '{"time":"x"}'])('a damaged marker %j is ignored', async (text) => {
    mockDisk.set(MARKER, Buffer.from(text));
    expect(await (await (await loadApp())()).wake()).toEqual({ message: null, unsaved: null });
  });
});
