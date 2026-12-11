import { once } from '../core/once';

export type WakeDeps = {
  resetInterrupted: () => Promise<void>;
  /** Resolves to a message for the user or null. */
  rescuePhoto: () => Promise<string | null>;
  run: () => Promise<void>;
};

const RESCUE_FAILED = 'Poslední fotku se zatím nepodařilo uložit.';

/** `message` stays until read; `unsaved` only until a later wake no longer reports it. */
export type WakeReport = { message: string | null; unsaved: string | null };

/**
 * Returns the function to call at the start and whenever there may be something to send.
 * It resolves without waiting for the queue.
 */
export const createWake = ({ resetInterrupted, rescuePhoto, run }: WakeDeps) => {
  const prepare = once(resetInterrupted);
  return async (): Promise<WakeReport> => {
    await prepare();
    const report = await rescuePhoto().then(
      (message) => ({ message, unsaved: null }),
      () => ({ message: null, unsaved: RESCUE_FAILED }),
    );
    void run();
    return report;
  };
};
