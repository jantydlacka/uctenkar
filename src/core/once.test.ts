import { once } from './once';

describe('once', () => {
  it('calls the function once and gives everybody the same result', async () => {
    const fn = jest.fn(async () => ({}));
    const call = once(fn);
    const [first, second] = await Promise.all([call(), call()]);
    expect(second).toBe(first);
    expect(await call()).toBe(first);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('tries again after a failure', async () => {
    const fn = jest.fn(async () => 'ok').mockRejectedValueOnce(new Error('no'));
    const call = once(fn);
    await expect(call()).rejects.toThrow('no');
    expect(await call()).toBe('ok');
    expect(await call()).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
