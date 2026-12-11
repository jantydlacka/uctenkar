import { createWake } from './wake';

const NOTHING = { message: null, unsaved: null };

const setUp = () => {
  const order: string[] = [];
  const step = (name: string) =>
    jest.fn(async () => {
      order.push(name);
    });
  const deps = {
    resetInterrupted: step('reset'),
    rescuePhoto: jest.fn(async (): Promise<string | null> => {
      order.push('rescue');
      return null;
    }),
    run: step('run'),
  };
  return { deps, order, wake: createWake(deps) };
};

describe('wake', () => {
  it('called twice resets interrupted receipts once, before anything is sent', async () => {
    const { wake, order } = setUp();
    await Promise.all([wake(), wake()]);
    expect(order).toEqual(['reset', 'rescue', 'rescue', 'run', 'run']);
    await wake();
    expect(order.filter((name) => name === 'reset')).toHaveLength(1);
    expect(order.filter((name) => name === 'run')).toHaveLength(3);
  });

  it('does not wait for the queue', async () => {
    const { wake, deps } = setUp();
    deps.run.mockReturnValue(new Promise(() => undefined));
    expect(await wake()).toEqual(NOTHING);
  });

  it('a failed reset sends nothing and is tried again next time', async () => {
    const { wake, deps, order } = setUp();
    deps.resetInterrupted.mockRejectedValueOnce(new Error('no database'));
    await expect(wake()).rejects.toThrow('no database');
    expect(order).toEqual([]);
    await wake();
    expect(order).toEqual(['reset', 'rescue', 'run']);
  });

  it('passes on the message about a lost photo', async () => {
    const { wake, deps } = setUp();
    deps.rescuePhoto.mockResolvedValueOnce('lost');
    expect(await wake()).toEqual({ message: 'lost', unsaved: null });
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it('a photo that cannot be rescued now is reported and the queue still runs', async () => {
    const { wake, deps, order } = setUp();
    deps.rescuePhoto.mockRejectedValueOnce(new Error('disk full'));
    expect(await wake()).toEqual({ message: null, unsaved: 'Poslední fotku se zatím nepodařilo uložit.' });
    expect(order).toEqual(['reset', 'run']);
  });

  it('a later rescue that does not fail ends the report', async () => {
    const { wake, deps } = setUp();
    deps.rescuePhoto.mockRejectedValueOnce(new Error('disk full'));
    await wake();
    expect(await wake()).toEqual(NOTHING);
  });
});
