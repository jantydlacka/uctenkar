import { once } from '../core/once';

export type WakeDeps = {
  resetInterrupted: () => Promise<void>;
  recoverPhoto: () => Promise<void>;
  run: () => Promise<void>;
};

const PHOTO_LOST = 'Poslední fotku se nepodařilo uložit. Vyfoťte ji prosím znovu.';

/**
 * Returns the function to call at the start and whenever there may be something to send.
 * It resolves, without waiting for the queue, to a message for the user or null.
 */
export const createWake = ({ resetInterrupted, recoverPhoto, run }: WakeDeps) => {
  const prepare = once(resetInterrupted);
  return async (): Promise<string | null> => {
    await prepare();
    const message = await recoverPhoto().then(
      () => null,
      () => PHOTO_LOST,
    );
    void run();
    return message;
  };
};
