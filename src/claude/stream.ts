import { isObject } from '../core/transcript';
import { readApiError } from './errors';
import type { ApiError } from './errors';

export type StreamedMessage = {
  text: string;
  stopReason: string | null;
  /** The whole message has arrived. */
  finished: boolean;
  error: ApiError | null;
};

// Events without any of these names carry nothing needed.
const USED_EVENTS = ['content_block_delta', 'message_delta', 'message_stop', 'error'];

// Throws on a broken event: skipping it could leave valid JSON with a piece missing.
const applyEvent = (message: StreamedMessage, event: unknown): void => {
  if (!isObject(event)) throw new Error('An event is not an object.');
  const delta = isObject(event.delta) ? event.delta : {};
  switch (event.type) {
    case 'content_block_delta':
      if (delta.type !== 'text_delta') break;
      if (typeof delta.text !== 'string') throw new Error('A text delta has no text.');
      message.text += delta.text;
      break;
    case 'message_delta':
      if (typeof delta.stop_reason === 'string') message.stopReason = delta.stop_reason;
      break;
    case 'message_stop':
      message.finished = true;
      break;
    case 'error':
      message.error = readApiError(event);
      break;
  }
};

/** Reads server-sent events up to the end of the message. Never throws; aborting `signal` ends it. */
export const readMessage = async (
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<StreamedMessage> => {
  const message: StreamedMessage = { text: '', stopReason: null, finished: false, error: null };
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel);

  const isOver = () => message.finished || message.error !== null;
  let name = '';
  let data: string[] = [];
  const endEvent = () => {
    const isUsed = name === '' ? data.join('') !== '' : USED_EVENTS.includes(name);
    if (isUsed && data.length > 0 && !isOver()) applyEvent(message, JSON.parse(data.join('\n')));
    name = '';
    data = [];
  };
  const readLine = (line: string) => {
    if (line === '') return endEvent();
    const [, field, value = ''] = /^(event|data)(?:: ?([^]*))?$/.exec(line) ?? [];
    if (field === 'event') name = value;
    if (field === 'data') data.push(value);
  };
  const decoder = new TextDecoder();
  let unfinishedLine = '';
  try {
    while (!isOver()) {
      const { done, value } = await reader.read();
      unfinishedLine += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = unfinishedLine.split(/\r?\n/);
      unfinishedLine = done ? '' : (lines.pop() ?? '');
      lines.forEach(readLine);
      if (done) {
        endEvent();
        break;
      }
    }
  } catch {
    // A broken connection or an unreadable event: the message stays unfinished.
  }
  return message;
};
