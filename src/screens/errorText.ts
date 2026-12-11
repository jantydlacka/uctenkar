import { WrongStateError } from '../data/receipts';
import { NewerDataError } from '../data/schema';
import { CameraError } from '../queue/camera';

const CAMERA_REFUSED = 'ERR_USER_REJECTED_PERMISSIONS';

/** What to tell the user; `fallback` unless the error is known. */
export const errorText = (error: unknown, fallback: string): string => {
  if (error instanceof CameraError || error instanceof WrongStateError || error instanceof NewerDataError) {
    return error.message;
  }
  if (error instanceof Error && 'code' in error && error.code === CAMERA_REFUSED) {
    return 'Povolte fotoaparát v nastavení telefonu.';
  }
  return fallback;
};
