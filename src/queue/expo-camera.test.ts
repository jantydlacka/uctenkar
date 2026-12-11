import { listCameraFiles, marker } from './expo-camera';

const mockDisk = new Map<string, { text: string; size: number; lastModified: number | null }>();

jest.mock('expo-image-picker', () => ({ launchCameraAsync: jest.fn() }));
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
    get exists() {
      return mockDisk.has(this.uri);
    }
    get size() {
      return mockDisk.get(this.uri)?.size ?? 0;
    }
    get lastModified() {
      return mockDisk.get(this.uri)?.lastModified ?? null;
    }
    write(text: string) {
      mockDisk.set(this.uri, { text, size: text.length, lastModified: 1 });
    }
    async text() {
      return mockDisk.get(this.uri)?.text ?? '';
    }
    delete() {
      mockDisk.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get exists() {
      return [...mockDisk.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    list() {
      return [...mockDisk.keys()].filter((uri) => uri.startsWith(`${this.uri}/`)).map((uri) => new File(uri));
    }
  }
  return { File, Directory, Paths: { cache: { uri: 'cache' }, document: { uri: 'document' } } };
});

beforeEach(() => mockDisk.clear());

describe('listCameraFiles', () => {
  it('lists the files of the camera with their names', async () => {
    mockDisk.set('cache/ImagePicker/a.jpeg', { text: '', size: 120, lastModified: 5000 });
    mockDisk.set('cache/other/b.jpeg', { text: '', size: 1, lastModified: 1 });
    expect(await listCameraFiles()).toEqual([
      { name: 'a.jpeg', uri: 'cache/ImagePicker/a.jpeg', size: 120, modified: 5000 },
    ]);
  });

  it('is empty without the folder of the camera', async () => {
    expect(await listCameraFiles()).toEqual([]);
  });
});

describe('marker', () => {
  it('keeps the failed rescues', async () => {
    await marker.save({ time: 1, draftId: 'd', knownFiles: ['x'], failures: 2 });
    expect(await marker.load()).toEqual({ time: 1, draftId: 'd', knownFiles: ['x'], failures: 2 });
  });

  it('without failed rescues has none', async () => {
    await marker.save({ time: 1, draftId: null, knownFiles: null });
    expect(await marker.load()).toEqual({ time: 1, draftId: null, knownFiles: null, failures: 0 });
  });

  it('that is not valid is no marker, and clear removes it', async () => {
    mockDisk.set('document/camera.json', { text: '{', size: 1, lastModified: 1 });
    expect(await marker.load()).toBeNull();
    await marker.clear();
    expect(mockDisk.size).toBe(0);
  });
});
