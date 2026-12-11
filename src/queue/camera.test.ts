import type { Db } from '../data/db';
import { createDraft, deleteReceipt, listDrafts } from '../data/receipts';
import { openTestDb } from '../data/test-db';
import { createCamera } from './camera';
import type { CameraResult } from './camera';

const TAKEN = '2026-03-20T12:00:00';
const PHOTO: CameraResult = { canceled: false, assets: [{ uri: 'camera.jpg' }] };
const CANCELED: CameraResult = { canceled: true, assets: null };

let db: Db;
beforeEach(async () => {
  db = await openTestDb();
});

/** Two calls with the same `target` stand for the app before and after Android killed it. */
const setUp = (target: { id: string | null } = { id: null }) => {
  let ids = 0;
  let photos = 0;
  const deps = {
    db,
    launch: jest.fn(async () => PHOTO),
    takePendingResult: jest.fn(async (): Promise<CameraResult | null> => null),
    storePhoto: jest.fn(async (_uri: string) => `photo${++photos}.jpg`),
    target: {
      save: async (id: string | null) => {
        target.id = id;
      },
      load: async () => target.id,
    },
    newId: () => `new${++ids}`,
    now: () => TAKEN,
  };
  return { deps, target, camera: createCamera(deps) };
};

const drafts = async () => (await listDrafts(db)).map(({ id, files }) => [id, ...files]);

describe('takePhoto', () => {
  it('starts a draft with the photo', async () => {
    const { camera, deps } = setUp();
    expect(await camera.takePhoto(null)).toBe('new1');
    expect(deps.storePhoto).toHaveBeenCalledWith('camera.jpg');
    expect(await listDrafts(db)).toEqual([{ id: 'new1', takenAt: TAKEN, files: ['photo1.jpg'] }]);
  });

  it('adds another part to the draft', async () => {
    const { camera } = setUp();
    const id = await camera.takePhoto(null);
    expect(await camera.takePhoto(id)).toBe(id);
    expect(await drafts()).toEqual([['new1', 'photo1.jpg', 'photo2.jpg']]);
  });

  it('records nothing until the file is stored', async () => {
    const { camera, deps } = setUp();
    deps.storePhoto.mockImplementation(async () => {
      expect(await drafts()).toEqual([]);
      throw new Error('disk full');
    });
    await expect(camera.takePhoto(null)).rejects.toThrow('disk full');
    expect(await drafts()).toEqual([]);
  });

  it('records nothing when the user takes no photo', async () => {
    const { camera, deps } = setUp();
    deps.launch.mockResolvedValue(CANCELED);
    expect(await camera.takePhoto(null)).toBeNull();
    expect(await drafts()).toEqual([]);
  });

  it('keeps the photo in a new draft when its draft is gone', async () => {
    const { camera } = setUp();
    const id = await camera.takePhoto(null);
    await deleteReceipt(db, 'new1');
    expect(await camera.takePhoto(id)).toBe('new2');
    expect(await drafts()).toEqual([['new2', 'photo2.jpg']]);
  });
});

describe('recoverPhoto', () => {
  const killedDuring = async (draftId: string | null) => {
    const before = setUp();
    before.deps.launch.mockRejectedValue(new Error('killed'));
    await expect(before.camera.takePhoto(draftId)).rejects.toThrow('killed');
    const after = setUp(before.target);
    after.deps.takePendingResult.mockResolvedValueOnce(PHOTO);
    await after.camera.recoverPhoto();
  };

  it('adds the photo to the draft it was taken for', async () => {
    await createDraft(db, 'first', TAKEN);
    await createDraft(db, 'second', TAKEN);
    await killedDuring('first');
    expect(await drafts()).toEqual([['first', 'photo1.jpg'], ['second']]);
  });

  it('never mixes the first photo of a receipt into another draft', async () => {
    await createDraft(db, 'old', TAKEN);
    await killedDuring(null);
    expect(await drafts()).toEqual([['old'], ['new1', 'photo1.jpg']]);
  });

  it.each([null, CANCELED])('does nothing with %j', async (result) => {
    const { camera, deps } = setUp();
    deps.takePendingResult.mockResolvedValue(result);
    await camera.recoverPhoto();
    expect(deps.storePhoto).not.toHaveBeenCalled();
    expect(await drafts()).toEqual([]);
  });

  it('fails when the camera reports an error', async () => {
    const { camera, deps } = setUp();
    deps.takePendingResult.mockResolvedValue({ code: 'ERR', message: 'failed' });
    await expect(camera.recoverPhoto()).rejects.toThrow();
  });
});
