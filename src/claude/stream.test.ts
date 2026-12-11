import { readMessage } from './stream';
import { answerEvents, bytesOf, sse, streamOf } from './testStream';

const read = (chunks: Uint8Array[], ending?: 'close' | 'break') =>
  readMessage(streamOf(chunks, ending), new AbortController().signal);

const TEXT = '{"nazev":"Žluťoučký krám 🍞"}';
const complete = { text: TEXT, stopReason: 'end_turn', finished: true, error: null };

describe('readMessage', () => {
  it('joins the text and leaves out thinking', async () => {
    expect(await read([bytesOf(sse(answerEvents(TEXT)))])).toEqual(complete);
  });

  it('stream split in the middle of a line and of a multibyte character', async () => {
    const bytes = bytesOf(sse(answerEvents(TEXT)));
    for (let at = 1; at < bytes.length; at += 1) {
      expect(await read([bytes.slice(0, at), bytes.slice(at)])).toEqual(complete);
    }
  });

  it('stream that comes byte by byte', async () => {
    const bytes = bytesOf(sse(answerEvents(TEXT)));
    expect(await read(Array.from(bytes, (byte) => Uint8Array.of(byte)))).toEqual(complete);
  });

  it('accepts CRLF, comments, a missing space and an unfinished last line', async () => {
    const text = sse(answerEvents(TEXT)).replace(/data: /g, 'data:').replace(/\n/g, '\r\n').trimEnd();
    expect(await read([bytesOf(`: hello\r\n\r\n${text}`)])).toEqual(complete);
  });

  it('ignores unknown events and unknown deltas', async () => {
    const [start, ...rest] = answerEvents(TEXT);
    const events = [
      start,
      { type: 'something_new', delta: { type: 'text_delta', text: 'no' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'new_delta', text: 'no' } },
      ...rest,
    ];
    expect(await read([bytesOf(sse(events))])).toEqual(complete);
  });

  it('stream ends without message_stop', async () => {
    const result = await read([bytesOf(sse(answerEvents(TEXT).slice(0, -1)))]);
    expect(result).toEqual({ ...complete, finished: false });
  });

  it('broken connection keeps the stop reason that has arrived', async () => {
    const events = answerEvents(TEXT, 'refusal').slice(0, -1);
    const result = await read([bytesOf(sse(events))], 'break');
    expect(result).toEqual({ ...complete, stopReason: 'refusal', finished: false });
  });

  it('an unreadable event is an unfinished stream, not an exception', async () => {
    const result = await read([bytesOf('data: {"type":"mess\n\ndata: null\n\ndata: 5\n\n')]);
    expect(result).toMatchObject({ finished: false, error: null });
  });

  it('reports an error event', async () => {
    const error = { type: 'error', error: { type: 'overloaded_error', message: 'busy' } };
    const result = await read([bytesOf(sse([...answerEvents(TEXT).slice(0, 8), error]))]);
    expect(result).toMatchObject({
      finished: false,
      error: { type: 'overloaded_error', code: null, message: 'busy' },
    });
  });

  it('does not wait for the end of the connection after message_stop', async () => {
    const body = streamOf([bytesOf(sse(answerEvents(TEXT)))], 'hang');
    expect(await readMessage(body, new AbortController().signal)).toEqual(complete);
  });

  it('cancels the reader when aborted', async () => {
    const onCancel = jest.fn();
    const controller = new AbortController();
    const reading = readMessage(streamOf([], 'hang', onCancel), controller.signal);
    controller.abort();
    expect(await reading).toMatchObject({ finished: false });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancels a body that arrives after the abort', async () => {
    const onCancel = jest.fn();
    const controller = new AbortController();
    controller.abort();
    expect(await readMessage(streamOf([], 'hang', onCancel), controller.signal)).toMatchObject({ finished: false });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
