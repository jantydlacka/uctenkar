import type { FailureKind } from '../core/status';
import { isObject } from '../core/transcript';

export type Failure = { kind: FailureKind; message: string };
export type ApiError = { type: string; code: string | null; message: string };

const permanent = (message: string): Failure => ({ kind: 'permanent', message });
const retry = (message: string): Failure => ({ kind: 'retry', message });
const stop = (message: string): Failure => ({ kind: 'stop', message });

export const OFFLINE: Failure = { kind: 'offline', message: 'Nejde se připojit k internetu.' };
export const TIMED_OUT = retry('Přepis trval příliš dlouho.');
export const INTERRUPTED = retry('Spojení se přerušilo.');
export const REFUSED = permanent('Claude tuto účtenku odmítl přepsat.');
export const TOO_LONG = permanent('Účtenka je na přepis příliš dlouhá.');
export const NOT_FINISHED = permanent('Claude přepis nedokončil.');
export const UNREADABLE = permanent('Přepis se nepovedl.');
export const NOT_RECEIPT = permanent('Na fotce není účtenka.');
export const NO_PHOTOS = permanent('Účtenka nemá žádnou fotku.');
export const INVALID_KEY = stop('API klíč neplatí.');

const NO_CREDIT = stop('Na účtu API došel kredit.');
const SPENT_LIMIT = stop('Na účtu API je vyčerpaný limit útraty.');
const REJECTED = permanent('Služba účtenku odmítla.');
const BUSY = retry('Služba je teď přetížená.');
const OUT_OF_ORDER = retry('Služba teď nefunguje.');

const BY_TYPE = new Map<string, Failure>([
  ['invalid_request_error', REJECTED],
  ['authentication_error', INVALID_KEY],
  ['billing_error', NO_CREDIT],
  ['permission_error', stop('API klíč neplatí nebo k přepisu nemá oprávnění.')],
  ['not_found_error', permanent('Model pro přepis není dostupný.')],
  ['conflict_error', REJECTED],
  ['request_too_large', permanent('Fotky jsou příliš velké.')],
  ['rate_limit_error', BUSY],
  ['overloaded_error', BUSY],
  ['api_error', OUT_OF_ORDER],
  ['timeout_error', OUT_OF_ORDER],
]);

const TYPE_OF_STATUS = new Map([
  [401, 'authentication_error'],
  [402, 'billing_error'],
  [403, 'permission_error'],
  [404, 'not_found_error'],
  [408, 'timeout_error'],
  [413, 'request_too_large'],
  [429, 'rate_limit_error'],
  [529, 'overloaded_error'],
]);

const typeOfStatus = (status: number): string =>
  TYPE_OF_STATUS.get(status) ?? (status >= 400 && status < 500 ? 'invalid_request_error' : 'api_error');

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Takes the parsed `{"error": …}` of a response or of a stream event; anything else gives blanks. */
export const readApiError = (json: unknown): ApiError => {
  const error = isObject(json) && isObject(json.error) ? json.error : {};
  return {
    type: textOrNull(error.type) ?? '',
    code: isObject(error.details) ? textOrNull(error.details.error_code) : null,
    message: textOrNull(error.message) ?? '',
  };
};

export const failureOfApiError = ({ type, code, message }: ApiError): Failure => {
  if (code === 'enforced_spend_limit_reached') return SPENT_LIMIT;
  // Reported as ordinary invalid requests; only the text tells them apart.
  if (/credit balance/i.test(message)) return NO_CREDIT;
  if (/usage limits?/i.test(message)) return SPENT_LIMIT;
  return BY_TYPE.get(type) ?? OUT_OF_ORDER;
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const failureOfResponse = (status: number, body: string): Failure => {
  const error = readApiError(parseJson(body));
  return failureOfApiError(BY_TYPE.has(error.type) ? error : { ...error, type: typeOfStatus(status) });
};
