import { failureOfApiError, failureOfResponse } from './errors';
import { apiError } from './testStream';

describe('failureOfResponse', () => {
  it.each([
    [400, 'invalid_request_error', 'permanent', 'Služba účtenku odmítla.'],
    [401, 'authentication_error', 'stop', 'API klíč neplatí.'],
    [402, 'billing_error', 'stop', 'Na účtu API došel kredit.'],
    [403, 'permission_error', 'stop', 'API klíč neplatí nebo k přepisu nemá oprávnění.'],
    [404, 'not_found_error', 'permanent', 'Model pro přepis není dostupný.'],
    [399, 'anything', 'retry', 'Služba teď nefunguje.'],
    [400, 'anything', 'permanent', 'Služba účtenku odmítla.'],
    [408, 'anything', 'retry', 'Služba teď nefunguje.'],
    [409, 'conflict_error', 'permanent', 'Služba účtenku odmítla.'],
    [413, 'request_too_large', 'permanent', 'Fotky jsou příliš velké.'],
    [422, 'anything', 'permanent', 'Služba účtenku odmítla.'],
    [429, 'rate_limit_error', 'retry', 'Služba je teď přetížená.'],
    [500, 'api_error', 'retry', 'Služba teď nefunguje.'],
    [503, 'anything', 'retry', 'Služba teď nefunguje.'],
    [504, 'timeout_error', 'retry', 'Služba teď nefunguje.'],
    [529, 'overloaded_error', 'retry', 'Služba je teď přetížená.'],
    [302, 'anything', 'retry', 'Služba teď nefunguje.'],
    [-1, 'anything', 'retry', 'Služba teď nefunguje.'],
  ])('%d %s is %s', (status, type, kind, message) => {
    expect(failureOfResponse(status, apiError(type))).toEqual({ kind, message });
  });

  it.each(['', '<html>', 'null', '[]', '{"error":"x"}', '{"error":{"type":1,"message":2,"details":3}}'])(
    'goes by the status when the body is %j',
    (body) => {
      expect(failureOfResponse(401, body).kind).toBe('stop');
      expect(failureOfResponse(503, body).kind).toBe('retry');
      expect(failureOfResponse(400, body).kind).toBe('permanent');
    },
  );

  it.each([
    [400, 'billing_error', 'stop'],
    [429, 'billing_error', 'stop'],
    [400, 'overloaded_error', 'retry'],
    [400, 'timeout_error', 'retry'],
    [429, 'invalid_request_error', 'permanent'],
  ])('%d with a known type %s is %s', (status, type, kind) => {
    expect(failureOfResponse(status, apiError(type)).kind).toBe(kind);
  });

  it.each([
    ['CREDIT BALANCE is too low', 'stop'],
    ['Credit balance exhausted', 'stop'],
    ['Usage limit reached', 'stop'],
    ['unexpected word: credit', 'permanent'],
    ['usage of the limit', 'permanent'],
    ['balance of the credit card', 'permanent'],
  ])('400 saying "%s" is %s', (message, kind) => {
    expect(failureOfResponse(400, apiError('invalid_request_error', message)).kind).toBe(kind);
  });

  it('400 about the credit balance is stop', () => {
    const body = apiError('invalid_request_error', 'Your credit balance is too low to access the API.');
    expect(failureOfResponse(400, body)).toEqual({ kind: 'stop', message: 'Na účtu API došel kredit.' });
  });

  it('a spent limit is stop, not a rate limit', () => {
    const body = apiError('rate_limit_error', 'x', { error_code: 'enforced_spend_limit_reached' });
    expect(failureOfResponse(429, body)).toEqual({
      kind: 'stop',
      message: 'Na účtu API je vyčerpaný limit útraty.',
    });
  });
});

describe('failureOfApiError', () => {
  it.each([
    ['invalid_request_error', 400],
    ['authentication_error', 401],
    ['billing_error', 402],
    ['permission_error', 403],
    ['not_found_error', 404],
    ['conflict_error', 409],
    ['request_too_large', 413],
    ['rate_limit_error', 429],
    ['api_error', 500],
    ['timeout_error', 504],
    ['overloaded_error', 529],
  ])('%s inside the stream is the same as HTTP %d', (type, status) => {
    expect(failureOfApiError({ type, code: null, message: '' })).toEqual(
      failureOfResponse(status, apiError(type)),
    );
  });

  it('credit text inside the stream is stop', () => {
    const message = 'Your credit balance is too low to access the API.';
    expect(failureOfApiError({ type: 'invalid_request_error', code: null, message }).kind).toBe('stop');
  });

  it.each(['new_error', '', 'toString'])('unknown type %j is retry', (type) => {
    expect(failureOfApiError({ type, code: null, message: '' }).kind).toBe('retry');
  });
});
