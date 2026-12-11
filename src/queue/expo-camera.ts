import { Directory, File, Paths } from 'expo-file-system';
import { launchCameraAsync } from 'expo-image-picker';

import { isObject } from '../core/transcript';
import type { CameraDeps, CameraMarker } from './camera';

const markerFile = () => new File(Paths.document, 'camera.json');

const parseMarker = (text: string): CameraMarker | null => {
  try {
    const json: unknown = JSON.parse(text);
    if (!isObject(json) || typeof json.time !== 'number') return null;
    const { time, draftId, knownFiles, failures } = json;
    return {
      time,
      draftId: typeof draftId === 'string' ? draftId : null,
      knownFiles: Array.isArray(knownFiles) ? knownFiles.filter((name) => typeof name === 'string') : null,
      failures: typeof failures === 'number' ? failures : 0,
    };
  } catch {
    return null;
  }
};

export const marker: CameraDeps['marker'] = {
  save: async (opened) => markerFile().write(JSON.stringify(opened)),
  load: async () => (markerFile().exists ? parseMarker(await markerFile().text()) : null),
  clear: async () => {
    if (markerFile().exists) markerFile().delete();
  },
};

// Full quality hands over the original file; lower ones compress the photo once more.
export const launch = () => launchCameraAsync({ mediaTypes: ['images'], quality: 1 });

export const listCameraFiles: CameraDeps['listCameraFiles'] = async () => {
  // Where expo-image-picker lets the camera write.
  const directory = new Directory(Paths.cache, 'ImagePicker');
  if (!directory.exists) return [];
  return directory
    .list()
    .filter((entry) => entry instanceof File)
    .map((file) => ({ name: file.name, uri: file.uri, size: file.size, modified: file.lastModified ?? 0 }));
};

export const readCameraFile = (uri: string): Promise<Uint8Array> => new File(uri).bytes();

export const removeCameraFile = async (uri: string): Promise<void> => new File(uri).delete();
