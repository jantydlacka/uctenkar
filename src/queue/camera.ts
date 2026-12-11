import type { Db } from '../data/db';
import { addPhoto, createDraft, listDrafts } from '../data/receipts';

/** The part of the results of `expo-image-picker` used here. */
export type CameraResult =
  | { canceled: boolean; assets: { uri: string }[] | null }
  | { code: string; message: string };

export type CameraDeps = {
  db: Db;
  launch: () => Promise<CameraResult>;
  /** The photo taken while Android killed the app, given only once. */
  takePendingResult: () => Promise<CameraResult | null>;
  storePhoto: (tempUri: string) => Promise<string>;
  /** The draft the camera was opened for; must outlive the app. */
  target: { save: (draftId: string | null) => Promise<void>; load: () => Promise<string | null> };
  newId: () => string;
  /** Local time, `YYYY-MM-DDTHH:mm:ss`. */
  now: () => string;
};

export const createCamera = ({ db, launch, takePendingResult, storePhoto, target, newId, now }: CameraDeps) => {
  const addToDraft = (draftId: string | null, file: string): Promise<string> =>
    db.tx(async (inside) => {
      const drafts = await listDrafts(inside);
      if (draftId !== null && drafts.some((draft) => draft.id === draftId)) {
        await addPhoto(inside, draftId, file);
        return draftId;
      }
      const id = newId();
      await createDraft(inside, id, now());
      await addPhoto(inside, id, file);
      return id;
    });

  const keep = async (result: CameraResult, draftId: string | null): Promise<string | null> => {
    if ('code' in result) throw new Error(result.message);
    const uri = result.assets?.[0]?.uri;
    return uri === undefined ? null : addToDraft(draftId, await storePhoto(uri));
  };

  /** Opens the camera. Returns the draft with the photo, a new one for `null`; or null when no photo was taken. */
  const takePhoto = async (draftId: string | null): Promise<string | null> => {
    await target.save(draftId);
    return keep(await launch(), draftId);
  };

  const recoverPhoto = async (): Promise<void> => {
    const result = await takePendingResult();
    if (result) await keep(result, await target.load());
  };

  return { takePhoto, recoverPhoto };
};
