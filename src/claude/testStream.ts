import type { FetchLike, HttpResponse } from './client';

type Event = { type: string } & Record<string, unknown>;

export const sse = (events: Event[]): string =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');

const textDelta = (text: string): Event => ({
  type: 'content_block_delta',
  index: 1,
  delta: { type: 'text_delta', text },
});

/** Events of a whole answer: a thinking block, then the text in two pieces. */
export const answerEvents = (text: string, stopReason = 'end_turn'): Event[] => [
  { type: 'message_start', message: { id: 'msg_1', content: [], stop_reason: null } },
  { type: 'ping' },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '{"hm' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  textDelta(text.slice(0, 7)),
  textDelta(text.slice(7)),
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
];

export const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** `ending` says what happens after the last chunk. */
export const streamOf = (
  chunks: Uint8Array[],
  ending: 'close' | 'break' | 'hang' = 'close',
  onCancel: () => void = () => undefined,
): ReadableStream<Uint8Array> => {
  const waiting = [...chunks];
  return new ReadableStream({
    pull: (controller) => {
      const chunk = waiting.shift();
      if (chunk) controller.enqueue(chunk);
      else if (ending === 'close') controller.close();
      else if (ending === 'break') controller.error(new Error('connection lost'));
    },
    cancel: onCancel,
  });
};

export const ok = (body: ReadableStream<Uint8Array> | null): HttpResponse => ({
  status: 200,
  body,
  text: () => Promise.reject(new Error('a stream is not read as text')),
});

export const okText = (text: string): HttpResponse => ok(streamOf([bytesOf(text)]));

export const httpError = (status: number, body: string): HttpResponse => ({
  status,
  body: null,
  text: async () => body,
});

export const apiError = (type: string, message = 'raw text', details?: object): string =>
  JSON.stringify({ type: 'error', error: { type, message, details }, request_id: 'req_1' });

type Call = { url: string; init: Parameters<FetchLike>[1] };

/** Answers the POST and the GET separately; a function that throws stands for a rejected fetch. */
export const fakeFetch = (
  onPost: (init: Call['init']) => HttpResponse | Promise<HttpResponse>,
  onGet: (init: Call['init']) => HttpResponse | Promise<HttpResponse> = () => {
    throw new Error('unexpected GET');
  },
) => {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return init.method === 'POST' ? onPost(init) : onGet(init);
  };
  return { fetch, calls };
};

export const rejected = (): never => {
  throw new Error('Network request failed');
};

/** Never settles, not even when aborted. */
export const hangs = () => new Promise<HttpResponse>(() => undefined);

export const receiptJson = (patch: Record<string, unknown> = {}): string =>
  JSON.stringify({
    je_uctenka: true,
    mena: 'CZK',
    obchod: { nazev: 'Žluťoučký krám 🍞', ico: '', prodejna: '1', pokladna: '' },
    datum: '2026-03-14',
    cas: '10:42',
    doklad: '1234567',
    celkem: '30,00',
    zaokrouhleni: '',
    k_uhrade: '30,00',
    platce_dph: true,
    polozky: [
      {
        poradi: 1,
        typ: 'zbozi',
        nazev: 'VZOROVÝ CHLÉB 500G',
        mnozstvi: '1',
        jednotka: 'KS',
        cena_za_jednotku: '30,00',
        cena: '30,00',
        slevy: [],
        ean: '',
        dph_sazba: 12,
        kategorie: 'potraviny/pecivo',
      },
    ],
    slevy_dokladu: [],
    platby: [{ typ: 'karta', castka: '30,00', vraceno: '' }],
    dph_rekapitulace: [{ sazba: 12, zaklad: '26,79', dph: '3,21', celkem: '30,00' }],
    ...patch,
  });
