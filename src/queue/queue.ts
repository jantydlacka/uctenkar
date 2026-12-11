import type { TranscribeResult } from '../claude/client';
import type { Failure } from '../claude/errors';
import type { Transcript } from '../core/transcript';
import { validate } from '../core/validate';
import type { ValidateResult } from '../core/validate';
import type { Db } from '../data/db';
import { claimNext, getReceipt, saveFailure, saveTranscript, WrongStateError } from '../data/receipts';

export type QueueState = { running: boolean; message: string | null };

export type QueueDeps = {
  db: Db;
  /** Base64 of a JPEG; throws when there is none. */
  readPhoto: (file: string) => Promise<string>;
  transcribe: (photosBase64: string[], apiKey: string) => Promise<TranscribeResult>;
  getApiKey: () => Promise<string | null>;
  /** Local date, `YYYY-MM-DD`. */
  today: () => string;
  keepAwake: { on: () => Promise<void>; off: () => Promise<void> };
};

type Listener = (state: QueueState) => void;
type Attempt = { ok: true; transcript: Transcript; validation: ValidateResult } | ({ ok: false } & Failure);
type Outcome = { stillPending: boolean; endMessage: string | null };

const NO_KEY: Attempt = { ok: false, kind: 'stop', message: 'Chybí API klíč.' };
const NO_PHOTO: Attempt = { ok: false, kind: 'permanent', message: 'Fotku účtenky nejde přečíst.' };
const UNEXPECTED: Attempt = { ok: false, kind: 'permanent', message: 'Přepis se nepovedl.' };
const NOT_SAVED: Failure = {
  kind: 'permanent',
  message: 'Přepis proběhl, ale nepodařilo se ho uložit. Nový pokus se znovu platí.',
};
const DATABASE_FAILED = 'Data v telefonu nejde uložit.';

const SETTLED: Outcome = { stillPending: false, endMessage: null };

export const createQueue = ({ db, readPhoto, transcribe, getApiKey, today, keepAwake }: QueueDeps) => {
  let current: Promise<void> | null = null;
  let rerun = false;
  let state: QueueState = { running: false, message: null };
  const listeners = new Set<Listener>();
  // Never awaited by the run; `on` and `off` only wait for each other.
  let display: Promise<void> = Promise.resolve();

  const notify = (listener: Listener): void => {
    try {
      listener(state);
    } catch {
      // A broken screen must not stop the queue.
    }
  };

  const publish = (next: QueueState): void => {
    state = next;
    listeners.forEach(notify);
  };

  const setDisplay = (change: () => Promise<void>): void => {
    display = display.then(change).catch(() => undefined);
  };

  const attempt = async (files: string[]): Promise<Attempt> => {
    const apiKey = await getApiKey().catch(() => null);
    if (!apiKey) return NO_KEY;
    const photos: string[] = [];
    try {
      for (const file of files) photos.push(await readPhoto(file));
    } catch {
      return NO_PHOTO;
    }
    try {
      const result = await transcribe(photos, apiKey);
      return result.ok ? { ...result, validation: validate(result.transcript, today()) } : result;
    } catch {
      return UNEXPECTED;
    }
  };

  const recordFailure = async (id: string, { kind, message }: Failure): Promise<Outcome> => {
    try {
      const status = await saveFailure(db, id, message, kind);
      const endsRun = kind === 'offline' || kind === 'stop';
      return { stillPending: status === 'pending', endMessage: endsRun ? message : null };
    } catch (error) {
      if (error instanceof WrongStateError) return SETTLED;
      throw error;
    }
  };

  /** A database error may also come after the transcript has been saved. */
  const isUnsaved = async (id: string): Promise<boolean> => {
    try {
      return (await getReceipt(db, id))?.status === 'processing';
    } catch {
      return true;
    }
  };

  const recordTranscript = async (id: string, transcript: Transcript, validation: ValidateResult): Promise<Outcome> => {
    for (let tries = 0; tries < 2; tries += 1) {
      try {
        await saveTranscript(db, id, transcript, validation);
        return SETTLED;
      } catch (error) {
        if (error instanceof WrongStateError || !(await isUnsaved(id))) return SETTLED;
      }
    }
    return recordFailure(id, NOT_SAVED);
  };

  const sendReceipt = async (id: string, files: string[]): Promise<Outcome> => {
    const result = await attempt(files);
    return result.ok ? recordTranscript(id, result.transcript, result.validation) : recordFailure(id, result);
  };

  /** Sends each waiting receipt except `failing` once and adds to them. Returns the message when the run has to end. */
  const sendWaiting = async (failing: string[]): Promise<string | null> => {
    const tried = [...failing];
    try {
      for (let next = await claimNext(db, tried); next; next = await claimNext(db, tried)) {
        tried.push(next.id);
        const { stillPending, endMessage } = await sendReceipt(next.id, next.files);
        if (endMessage !== null) return endMessage;
        if (stillPending) failing.push(next.id);
        publish(state);
      }
      return null;
    } catch {
      return DATABASE_FAILED;
    }
  };

  const drain = async (): Promise<void> => {
    publish({ running: true, message: null });
    setDisplay(keepAwake.on);
    const failing: string[] = [];
    let message: string | null;
    do {
      rerun = false;
      message = await sendWaiting(failing);
    } while (rerun && message === null);
    // No await from the check of `rerun` to here, or a run() in between would be lost.
    current = null;
    setDisplay(keepAwake.off);
    publish({ running: false, message });
  };

  /** Never throws. During a run it only makes sure that receipts waiting by now are sent too. */
  const run = (): Promise<void> => {
    rerun = true;
    current ??= Promise.resolve().then(drain);
    return current;
  };

  const subscribe = (listener: Listener): (() => void) => {
    listeners.add(listener);
    notify(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return { run, subscribe };
};
