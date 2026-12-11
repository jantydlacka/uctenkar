import { createWake } from './wake';

const setUp = () => {
  const order: string[] = [];
  const step = (name: string) =>
    jest.fn(async () => {
      order.push(name);
    });
  const deps = { resetInterrupted: step('reset'), recoverPhoto: step('recover'), run: step('run') };
  return { deps, order, wake: createWake(deps) };
};

describe('wake', () => {
  it('called twice resets interrupted receipts once, before anything is sent', async () => {
    const { wake, order } = setUp();
    await Promise.all([wake(), wake()]);
    expect(order).toEqual(['reset', 'recover', 'recover', 'run', 'run']);
    await wake();
    expect(order.filter((name) => name === 'reset')).toHaveLength(1);
    expect(order.filter((name) => name === 'run')).toHaveLength(3);
  });

  it('does not wait for the queue', async () => {
    const { wake, deps } = setUp();
    deps.run.mockReturnValue(new Promise(() => undefined));
    expect(await wake()).toBeNull();
  });

  it('a failed reset sends nothing and is tried again next time', async () => {
    const { wake, deps, order } = setUp();
    deps.resetInterrupted.mockRejectedValueOnce(new Error('no database'));
    await expect(wake()).rejects.toThrow('no database');
    expect(order).toEqual([]);
    await wake();
    expect(order).toEqual(['reset', 'recover', 'run']);
  });

  it('a photo that cannot be recovered is reported and the queue still runs', async () => {
    const { wake, deps, order } = setUp();
    deps.recoverPhoto.mockRejectedValueOnce(new Error('disk full'));
    expect(await wake()).toBe('Poslední fotku se nepodařilo uložit. Vyfoťte ji prosím znovu.');
    expect(order).toEqual(['reset', 'run']);
  });
});
