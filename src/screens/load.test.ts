import { startLoad } from './load';

const deferred = () => {
  let resolve: (value: string) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<string>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

const settle = () => new Promise(setImmediate);

describe('startLoad', () => {
  it('publishes the data or the failure', async () => {
    const publish = jest.fn();
    const error = new Error('no');
    startLoad(async () => 'data', publish);
    startLoad(() => Promise.reject(error), publish);
    await settle();
    expect(publish.mock.calls).toEqual([[{ ok: true, data: 'data' }], [{ ok: false, error }]]);
  });

  it('a stopped load publishes nothing, even when it ends after a newer one', async () => {
    const publish = jest.fn();
    const [older, newer, failing] = [deferred(), deferred(), deferred()];
    startLoad(() => older.promise, publish)();
    startLoad(() => failing.promise, publish)();
    startLoad(() => newer.promise, publish);
    newer.resolve('newer');
    await settle();
    older.resolve('older');
    failing.reject(new Error('late'));
    await settle();
    expect(publish.mock.calls).toEqual([[{ ok: true, data: 'newer' }]]);
  });
});
