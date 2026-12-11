import { fromModel } from '../core/transcript';
import type { Transcript } from '../core/transcript';
import * as failures from './errors';
import type { Failure } from './errors';
import { buildRequest } from './request';
import { readMessage } from './stream';
import type { StreamedMessage } from './stream';

export type HttpResponse = {
  status: number;
  body: ReadableStream<Uint8Array> | null;
  text: () => Promise<string>;
};

/** The part of `fetch` from `expo/fetch` used here. */
export type FetchLike = (
  url: string,
  init: {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    redirect: 'error';
    signal: AbortSignal;
  },
) => Promise<HttpResponse>;

export type ClientDeps = { fetch: FetchLike; timeoutMs: number };
export type TranscribeResult = { ok: true; transcript: Transcript } | ({ ok: false } & Failure);

export const TIMEOUT_MS = 5 * 60 * 1000;

const PROBE_TIMEOUT_MS = 10 * 1000;
const ERROR_BODY_TIMEOUT_MS = 10 * 1000;
const MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const MODELS_URL = 'https://api.anthropic.com/v1/models';

class TimedOut extends Error {}
class FetchRejected extends Error {}

const failed = (failure: Failure): TranscribeResult => ({ ok: false, ...failure });

/** Returns the key to send, or null when it could not stand in a header. */
const usableKey = (apiKey: string): string | null => {
  const key = apiKey.trim();
  return /^[\x21-\x7e]+$/.test(key) ? key : null;
};

const headersFor = (key: string) => ({ 'x-api-key': key, 'anthropic-version': '2026-10-21' });

/**
 * Aborts the signal when the time is up and also when the work is over, so nothing stays open.
 * `outer` is the signal of an enclosing limit.
 */
const withTimeLimit = async <T>(
  limitMs: number,
  work: (signal: AbortSignal) => Promise<T>,
  outer?: AbortSignal,
): Promise<T> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<never>((_, reject) => {
    const giveUp = () => reject(new TimedOut());
    timer = setTimeout(giveUp, limitMs);
    outer?.addEventListener('abort', giveUp);
  });
  try {
    // A race, because not every step of a request ends by itself when aborted.
    return await Promise.race([work(controller.signal), timeUp]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
};

/** Free of charge; returns the HTTP status. */
const askForModels = (key: string, { fetch, timeoutMs }: ClientDeps): Promise<number> =>
  withTimeLimit(Math.min(timeoutMs, PROBE_TIMEOUT_MS), async (signal) => {
    const response = await fetch(MODELS_URL, {
      method: 'GET',
      headers: headersFor(key),
      redirect: 'error',
      signal,
    });
    return response.status;
  });

const readTranscript = (text: string): TranscribeResult => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return failed(failures.UNREADABLE);
  }
  const result = fromModel(json);
  if ('invalid' in result) return failed(failures.UNREADABLE);
  if ('notReceipt' in result) return failed(failures.NOT_RECEIPT);
  return { ok: true, transcript: result };
};

const resultOf = ({ text, stopReason, finished, error }: StreamedMessage): TranscribeResult => {
  if (stopReason === 'refusal') return failed(failures.REFUSED);
  if (stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded') {
    return failed(failures.TOO_LONG);
  }
  if (error) return failed(failures.failureOfApiError(error));
  if (stopReason !== null && stopReason !== 'end_turn') return failed(failures.NOT_FINISHED);
  if (!finished || stopReason === null) return failed(failures.INTERRUPTED);
  return readTranscript(text);
};

const requestTranscript = async (
  photosBase64: string[],
  key: string,
  fetch: FetchLike,
  signal: AbortSignal,
): Promise<TranscribeResult> => {
  const body = JSON.stringify(buildRequest(photosBase64));
  const response = await fetch(MESSAGES_URL, {
    method: 'POST',
    headers: { ...headersFor(key), 'content-type': 'application/json' },
    body,
    redirect: 'error',
    signal,
  }).catch(() => {
    throw new FetchRejected();
  });
  if (response.status !== 200) {
    const errorBody = await withTimeLimit(
      ERROR_BODY_TIMEOUT_MS,
      async () => response.text(),
      signal,
    ).catch(() => '');
    return failed(failures.failureOfResponse(response.status, errorBody));
  }
  return response.body ? resultOf(await readMessage(response.body, signal)) : failed(failures.INTERRUPTED);
};

/** Never throws. One paid request at most. */
export const transcribe = async (
  photosBase64: string[],
  apiKey: string,
  deps: ClientDeps,
): Promise<TranscribeResult> => {
  if (photosBase64.length === 0) return failed(failures.NO_PHOTOS);
  const key = usableKey(apiKey);
  if (key === null) return failed(failures.INVALID_KEY);
  try {
    return await withTimeLimit(deps.timeoutMs, (signal) =>
      requestTranscript(photosBase64, key, deps.fetch, signal),
    );
  } catch (error) {
    if (error instanceof TimedOut) return failed(failures.TIMED_OUT);
    if (!(error instanceof FetchRejected)) return failed(failures.INTERRUPTED);
  }
  // A rejected fetch does not say whether the photos got through; with a working network they may have.
  try {
    await askForModels(key, deps);
    return failed(failures.INTERRUPTED);
  } catch {
    return failed(failures.OFFLINE);
  }
};

/** Never throws. `offline` also covers a service that cannot answer now: the key was not verified. */
export const checkKey = async (apiKey: string, deps: ClientDeps): Promise<'ok' | 'invalid' | 'offline'> => {
  const key = usableKey(apiKey);
  if (key === null) return 'invalid';
  try {
    const status = await askForModels(key, deps);
    if (status === 401 || status === 403) return 'invalid';
    return status === 200 ? 'ok' : 'offline';
  } catch {
    return 'offline';
  }
};
