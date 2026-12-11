import { localDateTime } from '../core/localTime';
import type { Db } from '../data/db';
import { addPhoto, createDraft, listDrafts } from '../data/receipts';
import { endsLikeJpeg } from './photos';

/** The part of the result of `expo-image-picker` used here. */
export type CameraResult = { canceled: boolean; assets: { uri: string }[] | null };

/** When the camera was opened (ms since 1970) and for which draft. */
export type CameraMarker = { time: number; draftId: string | null };

export type CameraFile = { uri: string; size: number; modified: number };

export type CameraDeps = {
  db: Db;
  launch: () => Promise<CameraResult>;
  /** Files of the camera in the cache; Android may kill the app before it learns about them. */
  listCameraFiles: () => Promise<CameraFile[]>;
  readCameraFile: (uri: string) => Promise<Uint8Array>;
  storePhoto: (tempUri: string) => Promise<string>;
  /** Must outlive the app. */
  marker: {
    save: (marker: CameraMarker) => Promise<void>;
    load: () => Promise<CameraMarker | null>;
    clear: () => Promise<void>;
  };
  newId: () => string;
  /** Milliseconds since 1970. */
  now: () => number;
};

const PHOTO_LOST = 'Poslední fotka se neuložila. Vyfoťte ji prosím znovu.';
const CAMERA_STUCK = 'Fotoaparát neodpovídá. Zavřete aplikaci a znovu ji otevřete.';

/** Its message is meant for the user. */
export class CameraError extends Error {}

export const createCamera = (deps: CameraDeps) => {
  const { db, launch, listCameraFiles, readCameraFile, storePhoto, marker, newId, now } = deps;
  let launching: (CameraMarker & { rescued: boolean }) | null = null;
  let last: Promise<unknown> = Promise.resolve();

  /** A rescue and the result of a launch must not handle the same photo at once. */
  const exclusively = <T>(work: () => Promise<T>): Promise<T> => {
    const result = last.then(work);
    last = result.catch(() => undefined);
    return result;
  };

  const clearMarker = () => marker.clear().catch(() => undefined);

  const addToDraft = ({ time, draftId }: CameraMarker, file: string): Promise<string> =>
    db.tx(async (inside) => {
      const drafts = await listDrafts(inside);
      if (draftId !== null && drafts.some((draft) => draft.id === draftId)) {
        await addPhoto(inside, draftId, file);
        return draftId;
      }
      const id = newId();
      await createDraft(inside, id, localDateTime(new Date(time)));
      await addPhoto(inside, id, file);
      return id;
    });

  const keep = async (opened: CameraMarker, uri: string): Promise<string> => {
    const id = await addToDraft(opened, await storePhoto(uri));
    await clearMarker();
    return id;
  };

  const findPhoto = async (since: number): Promise<string | null> => {
    // Some file systems keep the time in whole seconds.
    const earliest = Math.floor(since / 1000) * 1000;
    const uris = (await listCameraFiles())
      .filter(({ size, modified }) => size > 0 && modified >= earliest)
      .sort((a, b) => b.modified - a.modified)
      .map(({ uri }) => uri);
    for (const uri of uris) {
      if (endsLikeJpeg(await readCameraFile(uri))) return uri;
    }
    return uris[0] ?? null;
  };

  /** Returns the draft with the photo, or null when there is no photo. */
  const rescue = async (opened: CameraMarker): Promise<string | null> => {
    const uri = await findPhoto(opened.time);
    return uri === null ? null : keep(opened, uri);
  };

  const prepareLaunch = async (draftId: string | null) => {
    const left = await marker.load();
    const rescuedInto = left && (await rescue(left));
    if (rescuedInto !== null) {
      if (launching) launching.rescued = true;
      return { rescuedInto };
    }
    if (launching) throw new CameraError(CAMERA_STUCK);
    if (left) {
      await clearMarker();
      throw new CameraError(PHOTO_LOST);
    }
    const opened = { time: now(), draftId };
    await marker.save(opened);
    launching = { ...opened, rescued: false };
    return { opened: launching };
  };

  const settleLaunch = async (opened: CameraMarker & { rescued: boolean }, result: CameraResult) => {
    launching = null;
    if (opened.rescued) return null;
    const uri = result.assets?.[0]?.uri;
    if (uri !== undefined) return keep(opened, uri);
    await clearMarker();
    return null;
  };

  /**
   * Opens the camera. Returns the draft with the photo, a new one for `null`; or null when no photo was taken.
   * A photo left from an earlier launch is returned instead, without opening the camera.
   */
  const takePhoto = async (draftId: string | null): Promise<string | null> => {
    const { rescuedInto, opened } = await exclusively(() => prepareLaunch(draftId));
    if (!opened) return rescuedInto;
    let result: CameraResult;
    try {
      result = await launch();
    } catch (error) {
      await exclusively(() => settleLaunch(opened, { canceled: true, assets: null }));
      throw error;
    }
    return exclusively(() => settleLaunch(opened, result));
  };

  /** Finishes a launch the app did not live to see the end of. Returns a message for the user or null. */
  const rescuePhoto = (): Promise<string | null> =>
    exclusively(async () => {
      if (launching) return null;
      const left = await marker.load();
      if (!left || (await rescue(left)) !== null) return null;
      await clearMarker();
      return PHOTO_LOST;
    });

  return { takePhoto, rescuePhoto };
};
