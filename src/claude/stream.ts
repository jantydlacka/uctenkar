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

const applyEvent = (message: StreamedMessage, event: unknown): void => {
  if (!isObject(event)) return;
  const delta = isObject(event.delta) ? event.delta : {};
  switch (event.type) {
    case 'content_block_delta':
      if (delta.type === 'text_delta' && typeof delta.text === 'string') message.text += delta.text;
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

  // The API sends the JSON of each event on one `data:` line and repeats the event name in it.
  const readLine = (line: string) => {
    if (line.startsWith('data:')) applyEvent(message, JSON.parse(line.slice('data:'.length)));
  };
  const decoder = new TextDecoder();
  let unfinishedLine = '';
  try {
    while (!message.finished && !message.error) {
      const { done, value } = await reader.read();
      unfinishedLine += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = unfinishedLine.split('\n');
      unfinishedLine = done ? '' : (lines.pop() ?? '');
      lines.forEach(readLine);
      if (done) break;
    }
  } catch {
    // A broken connection or an unreadable event: the message stays unfinished.
  }
  return message;
};
