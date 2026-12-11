import { readMessage } from './stream';
import { answerEvents, bytesOf, sse, streamOf } from './testStream';

const read = (chunks: Uint8Array[], ending?: 'close' | 'break') =>
  readMessage(streamOf(chunks, ending), new AbortController().signal);

const TEXT = '{"nazev":"Žluťoučký\u2028krám 🍞"}';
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

  describe('one odd event before a complete answer', () => {
    const readAfter = (odd: string) => read([bytesOf(odd + sse(answerEvents(TEXT)))]);

    it.each([
      ['an unknown event that is not JSON', 'event: something_new\ndata: hello\n\n'],
      ['an unknown event over two lines', 'event: something_new\ndata: {\ndata: oops\n\n'],
      ['a ping that is not JSON', 'event: ping\ndata: hello\n\n'],
      ['an empty data line', 'data:\n\n'],
      ['an empty data line of an unknown event', 'event: something_new\ndata: \n\n'],
      ['an event without data', 'event: message_stop\n\n'],
    ])('%s is skipped', async (_, odd) => {
      expect(await readAfter(odd)).toEqual(complete);
    });

    it.each([
      ['broken JSON', 'event: content_block_delta\ndata: {"type":"content_bl\n\n'],
      ['not an object', 'event: content_block_delta\ndata: null\n\n'],
      ['empty data', 'event: content_block_delta\ndata:\n\n'],
      [
        'a text delta without text',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta"}}\n\n',
      ],
      ['broken JSON without a name', 'data: {"type":"content_bl\n\n'],
    ])('a broken known event is not skipped: %s', async (_, odd) => {
      expect(await readAfter(odd)).toMatchObject({ text: '', finished: false });
    });
  });

  it('joins the data lines of one event', async () => {
    const text = sse(answerEvents(TEXT)).replaceAll(',"index":1', '\ndata: ,"index":1');
    expect(text).toContain('\ndata: ,');
    expect(await read([bytesOf(text)])).toEqual(complete);
  });

  it('the name of an event does not carry over to the next one', async () => {
    const text = `event: something_new\ndata: {}\n\n${sse(answerEvents(TEXT)).replace(/event: .*\n/g, '')}`;
    expect(await read([bytesOf(text)])).toEqual(complete);
  });

  it.each(['one chunk', 'two chunks'])('an error after message_stop changes nothing, %s', async (chunks) => {
    const answer = bytesOf(sse(answerEvents(TEXT)));
    const error = bytesOf(sse([{ type: 'error', error: { type: 'api_error', message: 'x' } }]));
    const bytes = chunks === 'one chunk' ? [Uint8Array.of(...answer, ...error)] : [answer, error];
    expect(await read(bytes)).toEqual(complete);
  });

  it('stops reading after an error event on an open connection', async () => {
    const error = bytesOf(sse([{ type: 'error', error: { type: 'api_error', message: 'x' } }]));
    const body = streamOf([error], 'hang');
    expect(await readMessage(body, new AbortController().signal)).toMatchObject({
      finished: false,
      error: { type: 'api_error' },
    });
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
