import { strToU8, zipSync } from 'fflate';

import type { Db } from '../data/db';
import { openTestDb } from '../data/test-db';
import { createBackups } from './expo-transfer';

const mockDisk = new Map<string, Uint8Array>();
const mockOpen = { fails: false };
const mockPick = jest.fn();
const mockShare = jest.fn(async (_uri: string) => undefined);

jest.mock('expo-document-picker', () => ({ getDocumentAsync: () => mockPick() }));
jest.mock('expo-sharing', () => ({ shareAsync: (uri: string) => mockShare(uri) }));
jest.mock('expo-modules-core', () => ({ ...jest.requireActual('expo-modules-core'), uuid: { v4: () => 'id' } }));
jest.mock('../queue/expo-photos', () => ({
  createPhotoDirectory: () => undefined,
  photoFile: (name: string) => ({ bytes: async () => mockDisk.get(`photos/${name}`) }),
  removePhotoFile: async () => undefined,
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
      return this.uri.split('/').pop() ?? '';
    }
    create() {
      mockDisk.set(this.uri, new Uint8Array());
    }
    delete() {
      if (!mockDisk.delete(this.uri)) throw new Error(`no file ${this.uri}`);
    }
    open() {
      if (mockOpen.fails) throw new Error('cannot open');
      const uri = this.uri;
      return {
        offset: 0,
        get size() {
          return mockDisk.get(uri)?.length ?? null;
        },
        readBytes(length: number) {
          const bytes = mockDisk.get(uri)?.slice(this.offset, this.offset + length) ?? new Uint8Array();
          this.offset += bytes.length;
          return bytes;
        },
        writeBytes(chunk: Uint8Array) {
          const before = mockDisk.get(uri) ?? new Uint8Array();
          mockDisk.set(uri, new Uint8Array([...before, ...chunk]));
        },
        close: () => undefined,
      };
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    list() {
      return [...mockDisk.keys()].filter((uri) => uri.startsWith(`${this.uri}/`)).map((uri) => new File(uri));
    }
  }
  return { File, Directory, FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, Paths: { cache: { uri: 'cache' } } };
});

const PICKED = 'cache/DocumentPicker/copy.zip';
const ignore = () => undefined;

let db: Db;
beforeEach(async () => {
  db = await openTestDb();
  mockDisk.clear();
  mockOpen.fails = false;
  mockPick.mockReset();
  mockShare.mockClear();
});

describe('export on the phone', () => {
  it('deletes the backups it wrote before, and only those', async () => {
    mockDisk.set('cache/uctenkar-zaloha-2026-12-01.zip', strToU8('old'));
    mockDisk.set('cache/uctenkar-zaloha-2026-12-02.zip', strToU8('old'));
    mockDisk.set('cache/other.zip', strToU8('other'));
    await createBackups(db).exportBackup(ignore);
    const written = mockShare.mock.calls.map(([uri]) => uri);
    expect(written).toHaveLength(1);
    expect([...mockDisk.keys()].sort()).toEqual(['cache/other.zip', written[0]]);
  });
});

describe('import on the phone', () => {
  const picks = (bytes: Uint8Array) => {
    mockDisk.set(PICKED, bytes);
    mockPick.mockResolvedValue({ canceled: false, assets: [{ uri: PICKED }] });
  };

  const backupZip = () => zipSync({ 'data.json': strToU8('{"format":1,"receipts":[],"categoryMap":[]}') });

  it('deletes the copy of the file when it cannot be opened', async () => {
    picks(backupZip());
    mockOpen.fails = true;
    await expect(createBackups(db).chooseBackup(ignore)).rejects.toThrow('cannot open');
    expect(mockDisk.has(PICKED)).toBe(false);
  });

  it('deletes the copy of a file that is refused', async () => {
    picks(strToU8('not a zip'));
    await expect(createBackups(db).chooseBackup(ignore)).rejects.toThrow('Soubor není záloha');
    expect(mockDisk.has(PICKED)).toBe(false);
  });

  it('deletes the copy after the import and after a cancel', async () => {
    picks(backupZip());
    const imported = await createBackups(db).chooseBackup(ignore);
    expect(mockDisk.has(PICKED)).toBe(true);
    await imported?.importIt(ignore);
    expect(mockDisk.has(PICKED)).toBe(false);
    picks(backupZip());
    const cancelled = await createBackups(db).chooseBackup(ignore);
    cancelled?.discard();
    expect(mockDisk.has(PICKED)).toBe(false);
  });

  it('has nothing to delete when no file was chosen', async () => {
    mockPick.mockResolvedValue({ canceled: true, assets: null });
    expect(await createBackups(db).chooseBackup(ignore)).toBeNull();
  });
});
