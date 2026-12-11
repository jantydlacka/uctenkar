import { once } from '../core/once';

export type WakeDeps = {
  resetInterrupted: () => Promise<void>;
  /** Resolves to a message for the user or null. */
  rescuePhoto: () => Promise<string | null>;
  run: () => Promise<void>;
};

const RESCUE_FAILED = 'Poslední fotku se zatím nepodařilo uložit.';

/**
 * Returns the function to call at the start and whenever there may be something to send.
 * It resolves, without waiting for the queue, to a message for the user or null.
 */
export const createWake = ({ resetInterrupted, rescuePhoto, run }: WakeDeps) => {
  const prepare = once(resetInterrupted);
  return async (): Promise<string | null> => {
    await prepare();
    const message = await rescuePhoto().catch(() => RESCUE_FAILED);
    void run();
    return message;
  };
};
