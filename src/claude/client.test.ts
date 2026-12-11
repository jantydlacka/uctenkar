import type { fetch as expoFetch } from 'expo/fetch';

import { checkKey, TIMEOUT_MS, transcribe } from './client';
import type { FetchLike } from './client';
import {
  answerEvents,
  apiError,
  bytesOf,
  fakeFetch,
  hangs,
  httpError,
  ok,
  okText,
  receiptJson,
  rejected,
  sse,
  streamOf,
} from './testStream';

const KEY = 'invented-key';

// Checked by tsc: the app passes this one.
export type ExpoFetchFits = typeof expoFetch extends FetchLike ? true : never;
export const expoFetchFits: ExpoFetchFits = true;

type Fake = ReturnType<typeof fakeFetch>;
const send = (fake: Fake, key = KEY) => transcribe(['AAA', 'BBB'], key, { fetch: fake.fetch, timeoutMs: TIMEOUT_MS });
const check = (fake: Fake, key = KEY) => checkKey(key, { fetch: fake.fetch, timeoutMs: TIMEOUT_MS });
const answering = (text: string, stopReason?: string) =>
  fakeFetch(() => okText(sse(answerEvents(text, stopReason))));

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
});

describe('transcribe', () => {
  it('returns the transcript', async () => {
    const fake = answering(receiptJson());
    const result = await send(fake);
    expect(result).toMatchObject({
      ok: true,
      transcript: { obchod: { nazev: 'Žluťoučký krám 🍞' }, zaokrouhleni: null, necitelne_udaje: [] },
    });
    expect(fake.calls).toHaveLength(1);
  });

  it('sends the key, the version and the photos', async () => {
    const fake = answering(receiptJson());
    await send(fake, ` \n${KEY}\r\n `);
    const [{ url, init }] = fake.calls;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init.headers).toEqual({
      'x-api-key': KEY,
      'anthropic-version': '2026-10-21',
      'content-type': 'application/json',
    });
    const { messages } = JSON.parse(init.body ?? '');
    expect(messages[0].content.map((block: { source?: { data: string } }) => block.source?.data)).toEqual([
      'AAA',
      'BBB',
      undefined,
    ]);
  });

  it('reads the enums whatever their case', async () => {
    const answer = JSON.parse(receiptJson());
    answer.polozky[0].typ = 'ZBOZI';
    answer.polozky[0].kategorie = 'Potraviny/Pecivo';
    answer.platby[0].typ = 'Karta';
    expect(await send(answering(JSON.stringify(answer)))).toMatchObject({
      ok: true,
      transcript: {
        polozky: [{ typ: 'zbozi', kategorie: 'potraviny/pecivo', kategorie_neznama: null }],
        platby: [{ typ: 'karta' }],
        necitelne_udaje: [],
      },
    });
  });

  describe('HTTP errors', () => {
    it.each([
      [400, 'invalid_request_error', 'permanent'],
      [401, 'authentication_error', 'stop'],
      [402, 'billing_error', 'stop'],
      [403, 'permission_error', 'stop'],
      [404, 'not_found_error', 'permanent'],
      [413, 'request_too_large', 'permanent'],
      [429, 'rate_limit_error', 'retry'],
      [500, 'api_error', 'retry'],
      [529, 'overloaded_error', 'retry'],
    ])('%d is %s %s, without a probe', async (status, type, kind) => {
      const fake = fakeFetch(() => httpError(status, apiError(type)));
      expect(await send(fake)).toEqual({ ok: false, kind, message: expect.any(String) });
      expect(fake.calls).toHaveLength(1);
    });

    it.each([
      [400, apiError('invalid_request_error', 'Your credit balance is too low.'), 'Na účtu API došel kredit.'],
      [
        429,
        apiError('rate_limit_error', 'x', { error_code: 'enforced_spend_limit_reached' }),
        'Na účtu API je vyčerpaný limit útraty.',
      ],
      [
        400,
        apiError('invalid_request_error', 'You have reached your specified API usage limits.'),
        'Na účtu API je vyčerpaný limit útraty.',
      ],
    ])('%d is told apart by its body', async (status, body, message) => {
      expect(await send(fakeFetch(() => httpError(status, body)))).toEqual({ ok: false, kind: 'stop', message });
    });

    it.each([
      [401, 'stop'],
      [402, 'stop'],
      [400, 'permanent'],
    ])('%d with a body that never ends goes by the status after 10 s', async (status, kind) => {
      const fake = fakeFetch(() => ({ status, body: null, text: () => new Promise<string>(() => undefined) }));
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await result).toMatchObject({ kind });
      expect(fake.calls[0].init.signal.aborted).toBe(true);
    });

    it('an error body still stuck when the whole time is up leaves no timer', async () => {
      const fake = fakeFetch(async () => {
        await new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS - 1000));
        return { status: 500, body: null, text: () => new Promise<string>(() => undefined) };
      });
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
      expect(await result).toMatchObject({ kind: 'retry', message: 'Přepis trval příliš dlouho.' });
      expect(jest.getTimerCount()).toBe(0);
    });

    it('goes by the status when the body cannot be read', async () => {
      const fake = fakeFetch(() => ({ status: 401, body: null, text: async () => rejected() }));
      expect(await send(fake)).toMatchObject({ kind: 'stop' });
    });

    it('an error body that never ends is retry', async () => {
      const fake = fakeFetch(() => ({ status: 500, body: null, text: () => new Promise<string>(() => undefined) }));
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
      expect(await result).toMatchObject({ kind: 'retry' });
    });
  });

  describe('answers that are not a transcript', () => {
    it.each([
      ['refusal', receiptJson(), 'refusal', 'Claude tuto účtenku odmítl přepsat.'],
      ['max_tokens', receiptJson(), 'max_tokens', 'Účtenka je na přepis příliš dlouhá.'],
      ['a full context window', receiptJson(), 'model_context_window_exceeded', 'Účtenka je na přepis příliš dlouhá.'],
      ['another stop reason', receiptJson(), 'tool_use', 'Claude přepis nedokončil.'],
      ['an unknown stop reason', receiptJson(), 'new_reason', 'Claude přepis nedokončil.'],
      ['invalid JSON', '{"je_uctenka": tr', 'end_turn', 'Přepis se nepovedl.'],
      ['no text', '', 'end_turn', 'Přepis se nepovedl.'],
      ['a wrong shape', '{"je_uctenka": true}', 'end_turn', 'Přepis se nepovedl.'],
      ['not a receipt', receiptJson({ je_uctenka: false }), 'end_turn', 'Na fotce není účtenka.'],
    ])('%s is permanent', async (_, text, stopReason, message) => {
      expect(await send(answering(text, stopReason))).toEqual({ ok: false, kind: 'permanent', message });
    });

    it.each(['refusal', 'max_tokens'])('%s decides even if the stream then breaks', async (stopReason) => {
      const bytes = bytesOf(sse(answerEvents(receiptJson(), stopReason).slice(0, -1)));
      expect(await send(fakeFetch(() => ok(streamOf([bytes], 'break'))))).toMatchObject({ kind: 'permanent' });
    });
  });

  describe('interrupted stream', () => {
    const events = answerEvents(receiptJson());

    it.each([
      ['stream ends without message_stop', sse(events.slice(0, -1))],
      ['stream ends without a stop reason', sse(events.filter(({ type }) => type !== 'message_delta'))],
      ['empty stream', ''],
    ])('%s is retry', async (_, text) => {
      const fake = fakeFetch(() => okText(text));
      expect(await send(fake)).toMatchObject({ ok: false, kind: 'retry' });
      expect(fake.calls).toHaveLength(1);
    });

    it('broken connection is retry', async () => {
      const bytes = bytesOf(sse(events.slice(0, 8)));
      const fake = fakeFetch(() => ok(streamOf([bytes], 'break')));
      expect(await send(fake)).toMatchObject({ kind: 'retry' });
      expect(fake.calls).toHaveLength(1);
    });

    it('no body is retry', async () => {
      expect(await send(fakeFetch(() => ok(null)))).toMatchObject({ kind: 'retry' });
    });

    it.each([
      ['overloaded_error', 'retry'],
      ['invalid_request_error', 'permanent'],
      ['authentication_error', 'stop'],
      ['billing_error', 'stop'],
    ])('error event %s is %s', async (type, kind) => {
      const error = { type: 'error', error: { type, message: 'raw text' } };
      expect(await send(fakeFetch(() => okText(sse([...events.slice(0, 8), error]))))).toMatchObject({ kind });
    });
  });

  describe('rejected fetch', () => {
    it('is offline when the probe is rejected too', async () => {
      const fake = fakeFetch(rejected, rejected);
      expect(await send(fake)).toEqual({ ok: false, kind: 'offline', message: 'Nejde se připojit k internetu.' });
      const [, probe] = fake.calls;
      expect(probe.url).toBe('https://api.anthropic.com/v1/models');
      expect(probe.init).toMatchObject({
        method: 'GET',
        headers: { 'x-api-key': KEY, 'anthropic-version': '2026-10-21' },
      });
    });

    it.each([200, 401, 500])('is retry when the probe gets %d', async (status) => {
      expect(await send(fakeFetch(rejected, () => httpError(status, '')))).toMatchObject({ kind: 'retry' });
    });

    it('is offline when the probe gets no answer in time', async () => {
      const fake = fakeFetch(rejected, hangs);
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await result).toMatchObject({ kind: 'offline' });
      expect(fake.calls[1].init.signal.aborted).toBe(true);
    });
  });

  describe('time limit', () => {
    it('covers connecting; timeout is retry without a probe', async () => {
      const fake = fakeFetch(hangs);
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      expect(fake.calls[0].init.signal.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(await result).toEqual({ ok: false, kind: 'retry', message: 'Přepis trval příliš dlouho.' });
      expect(fake.calls[0].init.signal.aborted).toBe(true);
      expect(fake.calls).toHaveLength(1);
    });

    it('is retry without a probe also when the abort rejects the fetch', async () => {
      const fake = fakeFetch(
        ({ signal }) =>
          new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
      );
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
      expect(await result).toMatchObject({ kind: 'retry', message: 'Přepis trval příliš dlouho.' });
      expect(fake.calls).toHaveLength(1);
    });

    it('covers reading and leaves no reader behind', async () => {
      const onCancel = jest.fn();
      const bytes = bytesOf(sse(answerEvents(receiptJson()).slice(0, 8)));
      const fake = fakeFetch(() => ok(streamOf([bytes], 'hang', onCancel)));
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
      expect(await result).toMatchObject({ kind: 'retry', message: 'Přepis trval příliš dlouho.' });
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('cancels a response that comes too late', async () => {
      const onCancel = jest.fn();
      const fake = fakeFetch(async () => {
        await new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS + 1000));
        return ok(streamOf([], 'hang', onCancel));
      });
      const result = send(fake);
      await jest.advanceTimersByTimeAsync(TIMEOUT_MS + 1000);
      expect(await result).toMatchObject({ kind: 'retry' });
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('ends the connection after a finished answer too', async () => {
      const onCancel = jest.fn();
      const bytes = bytesOf(sse(answerEvents(receiptJson())));
      const fake = fakeFetch(() => ok(streamOf([bytes], 'hang', onCancel)));
      expect(await send(fake)).toMatchObject({ ok: true });
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it('is five minutes', () => {
      expect(TIMEOUT_MS).toBe(300_000);
    });
  });

  describe('key', () => {
    it.each(['', '  \n', 'klíč', 'a b', 'a\nb', 'sk\u200bant', 'sk\u0000'])(
      '%j cannot be a key: stop, nothing is sent',
      async (key) => {
        const fake = answering(receiptJson());
        expect(await send(fake, key)).toEqual({ ok: false, kind: 'stop', message: 'API klíč neplatí.' });
        expect(fake.calls).toHaveLength(0);
      },
    );
  });

  it('error message never contains the key', async () => {
    const leak = `key ${KEY} AAA`;
    const inStream = sse([{ type: 'error', error: { type: 'invalid_request_error', message: leak } }]);
    const throwing = () => {
      throw new Error(leak);
    };
    const fakes = [
      ...[400, 401, 403, 404, 413, 429, 500].map((status) =>
        fakeFetch(() => httpError(status, apiError('x', leak))),
      ),
      fakeFetch(() => okText(inStream)),
      fakeFetch(() => ok(null)),
      fakeFetch(throwing, throwing),
      answering(leak),
      answering(leak, 'refusal'),
    ];
    for (const fake of fakes) {
      const result = JSON.stringify(await send(fake));
      expect(result).not.toContain(KEY);
      expect(result).not.toContain('AAA');
    }
  });

  it('without photos nothing is sent', async () => {
    const fake = answering(receiptJson());
    expect(await transcribe([], KEY, { fetch: fake.fetch, timeoutMs: TIMEOUT_MS })).toEqual({
      ok: false,
      kind: 'permanent',
      message: 'Účtenka nemá žádnou fotku.',
    });
    expect(fake.calls).toHaveLength(0);
  });

  it('never throws', async () => {
    const broken = { get status(): number { return rejected(); }, body: null, text: async () => '' };
    expect(await send(fakeFetch(() => broken))).toMatchObject({ ok: false, kind: 'retry' });
  });
});

describe('checkKey', () => {
  it.each([
    [200, 'ok'],
    [401, 'invalid'],
    [403, 'invalid'],
    [201, 'offline'],
    [302, 'offline'],
    [400, 'offline'],
    [402, 'offline'],
    [404, 'offline'],
    [429, 'offline'],
    [500, 'offline'],
    [529, 'offline'],
  ])('%d is %s', async (status, expected) => {
    const fake = fakeFetch(rejected, () => httpError(status, ''));
    expect(await check(fake, `${KEY}\n`)).toBe(expected);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].url).toBe('https://api.anthropic.com/v1/models');
    expect(fake.calls[0].init.headers['x-api-key']).toBe(KEY);
  });

  it('is offline without a network', async () => {
    expect(await check(fakeFetch(rejected, rejected))).toBe('offline');
  });

  it('is offline when nothing answers in time', async () => {
    const result = check(fakeFetch(rejected, hangs));
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await result).toBe('offline');
  });

  it('keeps a shorter time limit of the caller', async () => {
    const result = checkKey(KEY, { fetch: hangs, timeoutMs: 1000 });
    await jest.advanceTimersByTimeAsync(1000);
    expect(await result).toBe('offline');
  });

  it('is invalid without asking when it cannot be a key', async () => {
    const fake = fakeFetch(rejected, rejected);
    expect(await check(fake, 'klíč')).toBe('invalid');
    expect(fake.calls).toHaveLength(0);
  });
});
