import type { Db } from '../data/db';
import { addPhoto, createDraft, deleteReceipt, finishDraft, listDrafts } from '../data/receipts';
import { openTestDb } from '../data/test-db';
import { createCamera } from './camera';
import type { CameraFile, CameraMarker, CameraResult } from './camera';

const TIME = new Date(2026, 2, 20, 12, 0, 0).getTime();
const TAKEN = '2026-03-20T12:00:00';
const CANCELED: CameraResult = { canceled: true, assets: null };
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 0xff, 0xd9]);
const CUT_JPEG = JPEG.slice(0, 5);

const photo = (uri: string): CameraResult => ({ canceled: false, assets: [{ uri }] });

let db: Db;
beforeEach(async () => {
  db = await openTestDb();
});

const newDisk = () => ({
  marker: null as CameraMarker | null,
  cache: new Map<string, CameraFile & { bytes: Uint8Array }>(),
  stored: [] as string[],
});

const addFile = (disk: ReturnType<typeof newDisk>, uri: string, modified: number, bytes = JPEG) =>
  disk.cache.set(uri, { uri, name: `name of ${uri}`, size: bytes.length, modified, bytes });

/** One life of the process; what is on the `disk` and in the database outlives it. */
const startApp = (disk = newDisk(), inDb = db) => {
  const clock = { time: TIME };
  const deps = {
    db: inDb,
    launch: jest.fn(async () => photo('camera.jpg')),
    listCameraFiles: jest.fn(async (): Promise<CameraFile[]> => [...disk.cache.values()]),
    readCameraFile: jest.fn(async (uri: string) => disk.cache.get(uri)?.bytes ?? new Uint8Array()),
    removeCameraFile: jest.fn(async (uri: string) => {
      disk.cache.delete(uri);
    }),
    storePhoto: jest.fn(async (uri: string) => {
      disk.stored.push(uri);
      return `${disk.stored.length}-${uri}`;
    }),
    marker: {
      save: jest.fn(async (marker: CameraMarker) => {
        disk.marker = marker;
      }),
      load: async () => disk.marker,
      clear: jest.fn(async () => {
        disk.marker = null;
      }),
    },
    newId: () => `new${++ids}`,
    now: () => clock.time,
  };
  return { deps, disk, clock, camera: createCamera(deps) };
};

let ids = 0;
beforeEach(() => {
  ids = 0;
});

const fresh = (draftId: string) => ({ draftId, rescued: false });
const rescued = (draftId: string) => ({ draftId, rescued: true });

const drafts = async () => (await listDrafts(db)).map(({ id, files }) => [id, ...files]);

/** Opens the camera and leaves it open; `settle` ends the launch. */
const openCamera = async (app: ReturnType<typeof startApp>, draftId: string | null = null) => {
  let settle: (result: CameraResult) => void = () => undefined;
  app.deps.launch.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
  const taken = app.camera.takePhoto(draftId);
  await new Promise(setImmediate);
  expect(app.deps.launch).toHaveBeenCalledTimes(1);
  return { taken, settle };
};

/** The process is killed behind the camera. */
const killBehindCamera = async (draftId: string | null = null, before = startApp()) => {
  await openCamera(before, draftId);
  return startApp(before.disk);
};

describe('takePhoto', () => {
  it('starts a draft with the photo', async () => {
    const { camera, disk } = startApp();
    expect(await camera.takePhoto(null)).toEqual(fresh('new1'));
    expect(await listDrafts(db)).toEqual([{ id: 'new1', takenAt: TAKEN, files: ['1-camera.jpg'] }]);
    expect(disk.marker).toBeNull();
  });

  it('adds another part to the draft', async () => {
    const { camera } = startApp();
    await camera.takePhoto(null);
    expect(await camera.takePhoto('new1')).toEqual(fresh('new1'));
    expect(await drafts()).toEqual([['new1', '1-camera.jpg', '2-camera.jpg']]);
  });

  it('leaves a marker before the camera opens', async () => {
    const app = startApp();
    addFile(app.disk, 'old.jpeg', TIME - 1000);
    await openCamera(app, 'draft');
    expect(app.disk.marker).toEqual({ time: TIME, draftId: 'draft', knownFiles: ['name of old.jpeg'] });
  });

  it('keeps the marker until the photo is recorded', async () => {
    const { camera, deps, disk } = startApp();
    deps.marker.clear.mockImplementation(async () => {
      expect(await drafts()).toEqual([['new1', '1-camera.jpg']]);
      disk.marker = null;
    });
    await camera.takePhoto(null);
    expect(deps.marker.clear).toHaveBeenCalledTimes(1);
  });

  it('records nothing when the user takes no photo', async () => {
    const { camera, deps, disk } = startApp();
    deps.launch.mockResolvedValue(CANCELED);
    expect(await camera.takePhoto(null)).toBeNull();
    expect(await drafts()).toEqual([]);
    expect(disk.marker).toBeNull();
  });

  it('clears the marker when the camera does not open, and can be used again', async () => {
    const { camera, deps, disk } = startApp();
    deps.launch.mockRejectedValueOnce(new Error('no permission'));
    await expect(camera.takePhoto(null)).rejects.toThrow('no permission');
    expect(disk.marker).toBeNull();
    expect(await camera.takePhoto(null)).toEqual(fresh('new1'));
  });

  it('keeps the photo in a new draft when its draft is gone', async () => {
    const { camera } = startApp();
    await camera.takePhoto(null);
    await deleteReceipt(db, 'new1');
    expect(await camera.takePhoto('new1')).toEqual(fresh('new2'));
    expect(await drafts()).toEqual([['new2', '2-camera.jpg']]);
  });

  it('a photo recorded is a success even when the marker cannot be cleared', async () => {
    const { camera, deps } = startApp();
    deps.marker.clear.mockRejectedValueOnce(new Error('busy'));
    expect(await camera.takePhoto(null)).toEqual(fresh('new1'));
  });

  it('a photo whose file cannot be stored is rescued next time', async () => {
    const { camera, deps, disk } = startApp();
    deps.launch.mockImplementationOnce(async () => {
      addFile(disk, 'camera.jpg', TIME + 5000);
      return photo('camera.jpg');
    });
    deps.storePhoto.mockRejectedValueOnce(new Error('disk full'));
    await expect(camera.takePhoto(null)).rejects.toThrow('disk full');
    expect(await drafts()).toEqual([]);
    expect(await camera.rescuePhoto()).toBeNull();
    expect(await drafts()).toEqual([['new1', '1-camera.jpg']]);
  });

  it('a photo that cannot be recorded leaves no empty draft and is rescued next time', async () => {
    let broken = true;
    const breaking = (inner: Db): Db => ({
      ...inner,
      all: (sql, params) => {
        if (broken && sql.includes('INSERT INTO photo')) return Promise.reject(new Error('database is locked'));
        return inner.all(sql, params);
      },
      tx: (fn) => inner.tx((inside) => fn(breaking(inside))),
    });
    const { camera, deps, disk } = startApp(newDisk(), breaking(db));
    deps.launch.mockImplementationOnce(async () => {
      addFile(disk, 'camera.jpg', TIME + 5000);
      return photo('camera.jpg');
    });
    await expect(camera.takePhoto(null)).rejects.toThrow('database is locked');
    expect(disk.stored).toHaveLength(1);
    expect(await drafts()).toEqual([]);
    broken = false;
    expect(await camera.rescuePhoto()).toBeNull();
    expect(await drafts()).toEqual([['new2', '2-camera.jpg']]);
  });
});

describe('rescuePhoto after the app was killed', () => {
  it('finds the photo, with the time of the marker', async () => {
    const { camera, disk, clock } = await killBehindCamera();
    addFile(disk, 'temp.jpeg', TIME + 5000);
    clock.time = TIME + 3600_000;
    expect(await camera.rescuePhoto()).toBeNull();
    expect(await listDrafts(db)).toEqual([{ id: 'new1', takenAt: TAKEN, files: ['1-temp.jpeg'] }]);
    expect(disk.marker).toBeNull();
    expect(await camera.rescuePhoto()).toBeNull();
    expect(disk.stored).toEqual(['temp.jpeg']);
  });

  it('two calls at once store the photo once', async () => {
    const { camera, disk } = await killBehindCamera();
    addFile(disk, 'temp.jpeg', TIME + 5000);
    expect(await Promise.all([camera.rescuePhoto(), camera.rescuePhoto()])).toEqual([null, null]);
    expect(disk.stored).toEqual(['temp.jpeg']);
  });

  it('adds the photo to the draft it was taken for', async () => {
    await createDraft(db, 'first', TAKEN);
    await createDraft(db, 'second', TAKEN);
    const { camera, disk } = await killBehindCamera('first');
    addFile(disk, 'temp.jpeg', TIME + 5000);
    await camera.rescuePhoto();
    expect(await drafts()).toEqual([['first', '1-temp.jpeg'], ['second']]);
  });

  it('never mixes the first photo of a receipt into another draft', async () => {
    await createDraft(db, 'old', TAKEN);
    const { camera, disk } = await killBehindCamera(null);
    addFile(disk, 'temp.jpeg', TIME + 5000);
    await camera.rescuePhoto();
    expect(await drafts()).toEqual([['old'], ['new1', '1-temp.jpeg']]);
  });

  it('makes a new draft when the receipt is no longer a draft', async () => {
    await createDraft(db, 'first', TAKEN);
    await addPhoto(db, 'first', 'a.jpg');
    const { camera, disk } = await killBehindCamera('first');
    await finishDraft(db, 'first');
    addFile(disk, 'temp.jpeg', TIME + 5000);
    await camera.rescuePhoto();
    expect(await drafts()).toEqual([['new1', '1-temp.jpeg']]);
  });

  it('takes the newest file', async () => {
    const { camera, disk } = await killBehindCamera();
    addFile(disk, 'older.jpeg', TIME + 4000);
    addFile(disk, 'newest.jpeg', TIME + 6000);
    addFile(disk, 'middle.jpeg', TIME + 5000);
    await camera.rescuePhoto();
    expect(disk.stored).toEqual(['newest.jpeg']);
  });

  it('prefers a whole photo to a newer one cut off', async () => {
    const { camera, disk } = await killBehindCamera();
    addFile(disk, 'whole.jpeg', TIME + 4000);
    addFile(disk, 'cut.jpeg', TIME + 6000, CUT_JPEG);
    await camera.rescuePhoto();
    expect(disk.stored).toEqual(['whole.jpeg']);
  });

  it('takes the largest file when none looks whole', async () => {
    const { camera, disk } = await killBehindCamera();
    addFile(disk, 'small.jpeg', TIME + 4000, CUT_JPEG.slice(0, 2));
    addFile(disk, 'largest.jpeg', TIME + 5000, CUT_JPEG);
    addFile(disk, 'newest.jpeg', TIME + 6000, CUT_JPEG.slice(0, 3));
    await camera.rescuePhoto();
    expect(disk.stored).toEqual(['largest.jpeg']);
  });

  it('does not depend on the clock', async () => {
    const { camera, disk } = await killBehindCamera();
    addFile(disk, 'temp.jpeg', TIME - 3600_000);
    await camera.rescuePhoto();
    expect(disk.stored).toEqual(['temp.jpeg']);
  });

  it('with only older and empty files says that the photo is lost, once', async () => {
    const before = startApp();
    addFile(before.disk, 'older.jpeg', TIME + 1000);
    const { camera, disk } = await killBehindCamera(null, before);
    addFile(disk, 'empty.jpeg', TIME + 1000, new Uint8Array());
    expect(await camera.rescuePhoto()).toBe('Poslední fotka se neuložila. Vyfoťte ji prosím znovu.');
    expect(disk.stored).toEqual([]);
    expect(await camera.rescuePhoto()).toBeNull();
  });

  it('never takes the previous photo, taken in the same second', async () => {
    const before = startApp();
    addFile(before.disk, 'previous.jpeg', TIME + 100);
    before.clock.time = TIME + 900;
    const { camera, disk } = await killBehindCamera(null, before);
    expect(await camera.rescuePhoto()).toBe('Poslední fotka se neuložila. Vyfoťte ji prosím znovu.');
    expect(disk.stored).toEqual([]);
  });

  it.each([
    ['refuses an older file', TIME + 900, []],
    ['takes a newer file', TIME + 901, ['temp.jpeg']],
  ])('%s when the files could not be listed before the launch', async (_, modified, stored) => {
    const before = startApp();
    before.clock.time = TIME + 900;
    before.deps.listCameraFiles.mockRejectedValueOnce(new Error('unreadable'));
    const { camera, disk } = await killBehindCamera(null, before);
    addFile(disk, 'temp.jpeg', modified);
    await camera.rescuePhoto();
    expect(disk.stored).toEqual(stored);
  });

  it('a failed rescue keeps the marker for the next one', async () => {
    const { camera, deps, disk } = await killBehindCamera();
    addFile(disk, 'temp.jpeg', TIME + 5000);
    deps.storePhoto.mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('disk full'));
    await expect(camera.rescuePhoto()).rejects.toThrow('disk full');
    await expect(camera.rescuePhoto()).rejects.toThrow('disk full');
    expect(disk.marker).not.toBeNull();
    expect(await camera.rescuePhoto()).toBeNull();
    expect(await drafts()).toEqual([['new1', '1-temp.jpeg']]);
  });

  it('that keeps failing gives up on the third try, says the photo is lost, and the camera opens again', async () => {
    const { camera, deps, disk } = await killBehindCamera();
    addFile(disk, 'temp.jpeg', TIME + 5000);
    deps.storePhoto.mockRejectedValue(new Error('disk full'));
    await expect(camera.rescuePhoto()).rejects.toThrow('disk full');
    await expect(camera.takePhoto(null)).rejects.toThrow('disk full');
    expect(await camera.rescuePhoto()).toBe('Poslední fotka se neuložila. Vyfoťte ji prosím znovu.');
    expect(disk.marker).toBeNull();
    expect(deps.launch).not.toHaveBeenCalled();
    deps.storePhoto.mockImplementation(async (uri: string) => `kept-${uri}`);
    expect(await camera.takePhoto(null)).toEqual(fresh('new1'));
    expect(deps.launch).toHaveBeenCalledTimes(1);
  });

  it('counts its failures across restarts of the app', async () => {
    const first = await killBehindCamera();
    addFile(first.disk, 'temp.jpeg', TIME + 5000);
    first.deps.storePhoto.mockRejectedValue(new Error('disk full'));
    await expect(first.camera.rescuePhoto()).rejects.toThrow('disk full');
    const second = startApp(first.disk);
    second.deps.storePhoto.mockRejectedValue(new Error('disk full'));
    await expect(second.camera.rescuePhoto()).rejects.toThrow('disk full');
    const third = startApp(first.disk);
    third.deps.storePhoto.mockRejectedValue(new Error('disk full'));
    await expect(third.camera.takePhoto(null)).rejects.toThrow('Poslední fotka se neuložila.');
    expect(first.disk.marker).toBeNull();
    third.deps.launch.mockResolvedValueOnce(CANCELED);
    expect(await third.camera.takePhoto(null)).toBeNull();
    expect(third.deps.launch).toHaveBeenCalledTimes(1);
  });

  it('skips a file that cannot be read and takes the next one', async () => {
    const { camera, deps, disk } = await killBehindCamera();
    addFile(disk, 'whole.jpeg', TIME + 4000);
    addFile(disk, 'unreadable.jpeg', TIME + 6000);
    deps.readCameraFile.mockImplementation(async (uri: string) => {
      if (uri === 'unreadable.jpeg') throw new Error('permission denied');
      return disk.cache.get(uri)?.bytes ?? new Uint8Array();
    });
    expect(await camera.rescuePhoto()).toBeNull();
    expect(disk.stored).toEqual(['whole.jpeg']);
  });

  it('saves a photo whose file could not be read once', async () => {
    const { camera, deps, disk } = await killBehindCamera();
    addFile(disk, 'temp.jpeg', TIME + 5000);
    deps.readCameraFile.mockRejectedValueOnce(new Error('busy'));
    await expect(camera.rescuePhoto()).rejects.toThrow();
    expect(disk.marker).not.toBeNull();
    expect(await camera.rescuePhoto()).toBeNull();
    expect(disk.stored).toEqual(['temp.jpeg']);
    expect(await drafts()).toEqual([['new1', '1-temp.jpeg']]);
  });

  it('with only a file that cannot be read tries again, then says the photo is lost and the camera opens', async () => {
    const { camera, deps, disk } = await killBehindCamera();
    addFile(disk, 'unreadable.jpeg', TIME + 5000);
    deps.readCameraFile.mockRejectedValue(new Error('permission denied'));
    await expect(camera.takePhoto(null)).rejects.toThrow();
    await expect(camera.rescuePhoto()).rejects.toThrow();
    expect(disk.marker).not.toBeNull();
    expect(deps.launch).not.toHaveBeenCalled();
    await expect(camera.takePhoto(null)).rejects.toThrow('Poslední fotka se neuložila.');
    expect(disk.marker).toBeNull();
    expect(disk.stored).toEqual([]);
    expect(await camera.takePhoto(null)).toEqual(fresh('new1'));
    expect(deps.launch).toHaveBeenCalledTimes(1);
  });

  it('when the files of the camera cannot be listed tries again, then gives up', async () => {
    const { camera, deps, disk } = await killBehindCamera();
    deps.listCameraFiles.mockRejectedValue(new Error('unreadable cache'));
    await expect(camera.rescuePhoto()).rejects.toThrow('unreadable cache');
    await expect(camera.rescuePhoto()).rejects.toThrow('unreadable cache');
    expect(disk.marker).not.toBeNull();
    expect(await camera.rescuePhoto()).toBe('Poslední fotka se neuložila. Vyfoťte ji prosím znovu.');
    expect(disk.marker).toBeNull();
  });

  it('does nothing without a marker', async () => {
    const { camera, disk } = startApp();
    addFile(disk, 'temp.jpeg', TIME + 5000);
    expect(await camera.rescuePhoto()).toBeNull();
    expect(disk.stored).toEqual([]);
  });

  it('takePhoto rescues first and does not open the camera', async () => {
    const { camera, deps, disk } = await killBehindCamera();
    addFile(disk, 'temp.jpeg', TIME + 5000);
    expect(await camera.takePhoto(null)).toEqual(rescued('new1'));
    expect(deps.launch).not.toHaveBeenCalled();
    expect(await drafts()).toEqual([['new1', '1-temp.jpeg']]);
  });

  it('takePhoto for another draft says which draft got the rescued photo', async () => {
    await createDraft(db, 'a', TAKEN);
    await createDraft(db, 'b', TAKEN);
    const { camera, disk } = await killBehindCamera('a');
    addFile(disk, 'temp.jpeg', TIME + 5000);
    expect(await camera.takePhoto('b')).toEqual(rescued('a'));
  });

  it('takePhoto reports a lost photo and works the next time', async () => {
    const { camera } = await killBehindCamera();
    await expect(camera.takePhoto(null)).rejects.toThrow('Poslední fotka se neuložila.');
    expect(await camera.takePhoto(null)).toEqual(fresh('new1'));
  });
});

describe('the file of the camera', () => {
  it('is deleted once its photo is recorded', async () => {
    const { camera, deps, disk } = startApp();
    addFile(disk, 'camera.jpg', TIME + 5000);
    deps.removeCameraFile.mockImplementation(async (uri) => {
      expect(await drafts()).toEqual([['new1', '1-camera.jpg']]);
      disk.cache.delete(uri);
    });
    await camera.takePhoto(null);
    expect([...disk.cache.keys()]).toEqual([]);
  });

  it('is deleted after a rescue, and no other file', async () => {
    const before = startApp();
    addFile(before.disk, 'older.jpeg', TIME - 1000);
    const { camera, disk } = await killBehindCamera(null, before);
    addFile(disk, 'temp.jpeg', TIME + 5000);
    await camera.rescuePhoto();
    expect([...disk.cache.keys()]).toEqual(['older.jpeg']);
  });

  it('that cannot be deleted does not matter', async () => {
    const { camera, deps } = startApp();
    deps.removeCameraFile.mockRejectedValue(new Error('busy'));
    expect(await camera.takePhoto(null)).toEqual(fresh('new1'));
  });

  it('is kept when the photo cannot be stored', async () => {
    const { camera, deps } = startApp();
    deps.storePhoto.mockRejectedValueOnce(new Error('disk full'));
    await expect(camera.takePhoto(null)).rejects.toThrow('disk full');
    expect(deps.removeCameraFile).not.toHaveBeenCalled();
  });
});

describe('a launch in progress', () => {
  it('does not lose its photo to the previous one, taken in the same second', async () => {
    const app = startApp();
    addFile(app.disk, 'previous.jpeg', TIME + 100);
    app.clock.time = TIME + 900;
    const { taken, settle } = await openCamera(app);
    await expect(app.camera.takePhoto(null)).rejects.toThrow('Zavřete aplikaci');
    settle(photo('camera.jpg'));
    expect(await taken).toEqual(fresh('new1'));
    expect(await drafts()).toEqual([['new1', '1-camera.jpg']]);
  });

  it('that fails after its photo was rescued is not an error', async () => {
    const app = startApp();
    let fail: (error: Error) => void = () => undefined;
    app.deps.launch.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const taken = app.camera.takePhoto(null);
    await new Promise(setImmediate);
    addFile(app.disk, 'temp.jpeg', TIME + 5000);
    await app.camera.takePhoto(null);
    fail(new Error('no file'));
    expect(await taken).toBeNull();
  });

  it('is not touched by rescuePhoto, not even while its photo is being stored', async () => {
    const app = startApp();
    const { taken, settle } = await openCamera(app);
    addFile(app.disk, 'temp.jpeg', TIME + 5000);
    expect(await app.camera.rescuePhoto()).toBeNull();
    expect(app.disk.stored).toEqual([]);
    expect(app.disk.marker).not.toBeNull();
    settle(photo('camera.jpg'));
    expect(await app.camera.rescuePhoto()).toBeNull();
    expect(await taken).toEqual(fresh('new1'));
    expect(await app.camera.rescuePhoto()).toBeNull();
    expect(await drafts()).toEqual([['new1', '1-camera.jpg']]);
  });

  it('called together, rescuePhoto and takePhoto do not disturb each other', async () => {
    const { camera } = startApp();
    const [taken, message] = await Promise.all([camera.takePhoto(null), camera.rescuePhoto()]);
    expect([taken, message]).toEqual([fresh('new1'), null]);
    expect(await drafts()).toEqual([['new1', '1-camera.jpg']]);
  });

  it('that never ends is rescued by the next takePhoto, and its late result is not stored again', async () => {
    const app = startApp();
    const { taken, settle } = await openCamera(app);
    addFile(app.disk, 'temp.jpeg', TIME + 5000);
    expect(await app.camera.takePhoto(null)).toEqual(rescued('new1'));
    expect(app.deps.launch).toHaveBeenCalledTimes(1);
    expect(app.disk.marker).toBeNull();
    settle(photo('camera.jpg'));
    expect(await taken).toBeNull();
    expect(await drafts()).toEqual([['new1', '1-temp.jpeg']]);
    expect(await app.camera.takePhoto(null)).toEqual(fresh('new2'));
  });

  it('with nothing to rescue asks to reopen the app and keeps the marker', async () => {
    const app = startApp();
    await openCamera(app);
    await expect(app.camera.takePhoto(null)).rejects.toThrow('Zavřete aplikaci a znovu ji otevřete.');
    expect(app.disk.marker).not.toBeNull();
    expect(app.deps.launch).toHaveBeenCalledTimes(1);
  });

  it('already rescued still asks to reopen the app', async () => {
    const app = startApp();
    await openCamera(app);
    addFile(app.disk, 'temp.jpeg', TIME + 5000);
    await app.camera.takePhoto(null);
    await expect(app.camera.takePhoto(null)).rejects.toThrow('Zavřete aplikaci');
    expect(app.disk.stored).toEqual(['temp.jpeg']);
  });

  it('whose result comes during a failing rescue is stored', async () => {
    const app = startApp();
    const { taken, settle } = await openCamera(app);
    addFile(app.disk, 'temp.jpeg', TIME + 5000);
    app.deps.storePhoto.mockImplementationOnce(async () => {
      settle(photo('camera.jpg'));
      await new Promise(setImmediate);
      throw new Error('disk full');
    });
    await expect(app.camera.takePhoto(null)).rejects.toThrow('disk full');
    expect(await taken).toEqual(fresh('new1'));
    expect(await drafts()).toEqual([['new1', '1-camera.jpg']]);
  });
});
