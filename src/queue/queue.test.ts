import type { TranscribeResult } from '../claude/client';
import type { FailureKind } from '../core/status';
import { makeReceipt, TODAY } from '../core/testReceipt';
import type { Db, SqlValue } from '../data/db';
import {
  addPhoto,
  claimNext,
  createDraft,
  deleteReceipt,
  finishDraft,
  getReceipt,
  monthOverview,
  requestRetry,
  resetInterrupted,
} from '../data/receipts';
import { openTestDb } from '../data/test-db';
import { createQueue } from './queue';
import type { QueueDeps, QueueState } from './queue';

const TAKEN = '2026-03-20T12:00:00';
const OK: TranscribeResult = { ok: true, transcript: makeReceipt() };
const DB_MESSAGE = 'Data v telefonu nejde uložit.';
const SAVE_MESSAGE =
  'Přepis proběhl, ale nepodařilo se ho uložit. Nový pokus se znovu platí.';

const failing = (kind: FailureKind, message: string = kind): TranscribeResult => ({ ok: false, kind, message });

let db: Db;
beforeEach(async () => {
  db = await openTestDb();
});

const addPending = async (id: string, files = [`${id}.jpg`]) => {
  await createDraft(db, id, TAKEN);
  for (const file of files) await addPhoto(db, id, file);
  await finishDraft(db, id);
};

const row = async (id: string) => {
  const [found] = await db.all<{ status: string; attempts: number; error: string | null }>(
    'SELECT status, attempts, error FROM receipt WHERE id = ?',
    [id],
  );
  return found;
};

const setUp = (patch: Partial<Pick<QueueDeps, 'db' | 'today'>> = {}) => {
  const deps = {
    db,
    readPhoto: jest.fn(async (file: string) => `data of ${file}`),
    shrinkPhoto: jest.fn(async (_file: string): Promise<string | null> => null),
    deletePhoto: jest.fn(async (_file: string) => undefined),
    transcribe: jest.fn(async (_photos: string[], _apiKey: string): Promise<TranscribeResult> => OK),
    getApiKey: jest.fn(async (): Promise<string | null> => 'key'),
    today: () => TODAY,
    keepAwake: { on: jest.fn(async () => undefined), off: jest.fn(async () => undefined) },
    ...patch,
  };
  const queue = createQueue(deps);
  const states: QueueState[] = [];
  queue.subscribe((state) => states.push(state));
  const messages = () => states.map((state) => state.message).filter((message) => message !== null);
  const sent = () => deps.transcribe.mock.calls.map(([photos]) => photos[0].replace('data of ', ''));
  return { ...queue, deps, states, messages, sent };
};

/** The database with `fail` called before every statement; it may throw. */
const spying = (fail: (sql: string) => void): Db => {
  const wrap = (inner: Db): Db => ({
    run: async (sql: string, params?: SqlValue[]) => {
      fail(sql);
      return inner.run(sql, params);
    },
    all: async <T>(sql: string, params?: SqlValue[]) => {
      fail(sql);
      return inner.all<T>(sql, params);
    },
    tx: (fn) => inner.tx((inside) => fn(wrap(inside))),
  });
  return wrap(db);
};

const SAVES_TRANSCRIPT = /SET status = \?, previous_status = NULL/;
const READS_STATUS = /duplicate_of AS duplicateOf FROM receipt WHERE id/;
const SAVES_FAILURE = /SET status = \?, attempts = \?/;

/** Fails the first `times` matching statements. */
const breaking = (pattern: RegExp, times: number): Db => {
  let left = times;
  return spying((sql) => {
    if (pattern.test(sql) && left > 0) {
      left -= 1;
      throw new Error('database is locked');
    }
  });
};

describe('sending', () => {
  it('sends all photos of a receipt and saves the transcript', async () => {
    await addPending('a', ['1.jpg', '2.jpg']);
    const { run, deps, messages } = setUp();
    await run();
    expect(deps.transcribe.mock.calls).toEqual([[['data of 1.jpg', 'data of 2.jpg'], 'key']]);
    expect(await getReceipt(db, 'a')).toMatchObject({ status: 'done', totalHalere: 3000 });
    expect(messages()).toEqual([]);
  });

  it('validates against the local date', async () => {
    await addPending('a');
    await setUp({ today: () => '2026-03-13' }).run();
    expect((await getReceipt(db, 'a'))?.findings).toMatchObject([{ check: 'datum_mimo_rozsah' }]);
  });

  it('crash during processing is picked up again after start', async () => {
    await addPending('a');
    await claimNext(db, []);
    const { run, deps } = setUp();
    await run();
    expect(deps.transcribe).not.toHaveBeenCalled();
    await resetInterrupted(db);
    await run();
    expect(await row('a')).toMatchObject({ status: 'done' });
  });

  it('failed retry keeps the old transcript and total', async () => {
    await addPending('a');
    const { run, deps } = setUp();
    await run();
    await requestRetry(db, 'a');
    deps.transcribe.mockResolvedValue(failing('permanent', 'Přepis se nepovedl.'));
    await run();
    expect(await getReceipt(db, 'a')).toMatchObject({
      status: 'done',
      error: 'Přepis se nepovedl.',
      transcript: { doklad: '1234567' },
    });
    expect((await monthOverview(db, '2026-03')).total).toBe(3000);
  });
});

describe('one run at a time', () => {
  it('two run() calls send a receipt once', async () => {
    await addPending('a');
    const { run, sent } = setUp();
    await Promise.all([run(), run()]);
    expect(sent()).toEqual(['a.jpg']);
  });

  it('a second run() during a transcription neither resets nor sends the receipt', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp();
    let second: Promise<void> | undefined;
    deps.transcribe.mockImplementation(async () => {
      second ??= run();
      expect(await row('a')).toMatchObject({ status: 'processing', attempts: 0 });
      return OK;
    });
    await run();
    await second;
    expect(sent()).toEqual(['a.jpg']);
    expect(await row('a')).toMatchObject({ status: 'done' });
  });

  it('a receipt that becomes pending during the last one is sent too', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp();
    deps.transcribe.mockImplementationOnce(async () => {
      await addPending('b');
      void run();
      return OK;
    });
    await run();
    expect(sent()).toEqual(['a.jpg', 'b.jpg']);
  });

  it('a receipt added while the run is finding out that nothing waits is sent too', async () => {
    let claims = 0;
    const spied = spying((sql) => {
      if (sql.includes("SET status = 'processing'")) claims += 1;
    });
    const { run, sent } = setUp({ db: spied });
    const first = run();
    while (claims === 0) await Promise.resolve();
    const added = addPending('a').then(run);
    await Promise.all([first, added]);
    expect(sent()).toEqual(['a.jpg']);
  });

  it('a manual retry of a receipt already sent in this run is sent again', async () => {
    await addPending('a');
    await addPending('b');
    const { run, deps, sent } = setUp();
    deps.transcribe.mockResolvedValueOnce(failing('permanent')).mockImplementationOnce(async () => {
      await requestRetry(db, 'a');
      void run();
      return OK;
    });
    await run();
    expect(sent()).toEqual(['a.jpg', 'b.jpg', 'a.jpg']);
  });
});

describe('failures', () => {
  it.each([false, true])('one run sends a failing receipt at most once (run() called meanwhile: %s)', async (again) => {
    await addPending('a');
    const { run, deps, sent } = setUp();
    deps.transcribe.mockImplementation(async () => {
      if (again) void run();
      return failing('retry');
    });
    await run();
    expect(sent()).toEqual(['a.jpg']);
    expect(await row('a')).toMatchObject({ status: 'pending', attempts: 1 });
  });

  it('three timeouts end in error and the next receipt is sent', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp();
    deps.transcribe.mockResolvedValue(failing('retry', 'Přepis trval příliš dlouho.'));
    await run();
    await run();
    await addPending('b');
    deps.transcribe.mockImplementation(async ([photo]) =>
      photo.includes('a.jpg') ? failing('retry', 'Přepis trval příliš dlouho.') : OK,
    );
    await run();
    await run();
    expect(sent().filter((file) => file === 'a.jpg')).toHaveLength(3);
    expect(await row('a')).toEqual({ status: 'error', attempts: 3, error: 'Přepis trval příliš dlouho.' });
    expect(await row('b')).toMatchObject({ status: 'done' });
  });

  it.each([false, true])(
    'offline stops the run and does not count as an attempt (run() called meanwhile: %s)',
    async (again) => {
      await addPending('a');
      await addPending('b');
      const { run, deps, sent, states } = setUp();
      deps.transcribe.mockImplementation(async () => {
        if (again) void run();
        return failing('offline', 'Nejde se připojit k internetu.');
      });
      await run();
      expect(sent()).toEqual(['a.jpg']);
      expect(await row('a')).toMatchObject({ status: 'pending', attempts: 0 });
      expect(await row('b')).toMatchObject({ status: 'pending', attempts: 0 });
      expect(states.at(-1)).toEqual({ running: false, message: 'Nejde se připojit k internetu.' });
    },
  );

  it('invalid key with three waiting receipts keeps all three pending and reports once', async () => {
    for (const id of ['a', 'b', 'c']) await addPending(id);
    const { run, deps, messages, states } = setUp();
    deps.transcribe.mockResolvedValue(failing('stop', 'API klíč neplatí.'));
    await run();
    for (const id of ['a', 'b', 'c']) expect(await row(id)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(deps.transcribe).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual(['API klíč neplatí.']);
    deps.transcribe.mockResolvedValue(OK);
    states.length = 0;
    await run();
    expect(states[0]).toEqual({ running: true, message: null });
    expect(messages()).toEqual([]);
  });

  it('permanent error does not block the next receipt', async () => {
    await addPending('a');
    await addPending('b');
    const { run, deps } = setUp();
    deps.transcribe.mockResolvedValueOnce(failing('permanent', 'Na fotce není účtenka.'));
    await run();
    expect(await row('a')).toMatchObject({ status: 'error', error: 'Na fotce není účtenka.' });
    expect(await row('b')).toMatchObject({ status: 'done' });
  });

  it.each([
    ['missing', async () => null],
    ['empty', async () => ''],
    ['unreadable', () => Promise.reject(new Error('keystore'))],
  ])('%s API key leaves everything pending and sends nothing', async (_, getApiKey) => {
    await addPending('a');
    await addPending('b');
    const { run, deps, messages } = setUp();
    deps.getApiKey.mockImplementation(getApiKey);
    await run();
    expect(deps.transcribe).not.toHaveBeenCalled();
    expect(await row('a')).toMatchObject({ status: 'pending', attempts: 0 });
    expect(await row('b')).toMatchObject({ status: 'pending', attempts: 0 });
    expect(messages()).toEqual(['Chybí API klíč.']);
  });

  it('missing photo file is an error, not a send', async () => {
    await addPending('a', ['1.jpg', 'missing.jpg']);
    await addPending('b');
    const { run, deps, sent } = setUp();
    deps.readPhoto.mockImplementation(async (file) => {
      if (file === 'missing.jpg') throw new Error('no such file');
      return `data of ${file}`;
    });
    await run();
    expect(sent()).toEqual(['b.jpg']);
    expect(await row('a')).toEqual({ status: 'error', attempts: 0, error: 'Fotku účtenky nejde přečíst.' });
  });

  it('an unexpected exception is a permanent error', async () => {
    await addPending('a');
    await addPending('b');
    const { run, deps } = setUp();
    deps.transcribe.mockRejectedValueOnce(new Error('bug'));
    await run();
    expect(await row('a')).toMatchObject({ status: 'error', error: 'Přepis se nepovedl.' });
    expect(await row('b')).toMatchObject({ status: 'done' });
  });
});

describe('receipt deleted or changed during its transcription', () => {
  it.each([
    ['deleted, transcribed', () => deleteReceipt(db, 'a'), OK],
    ['deleted, failed', () => deleteReceipt(db, 'a'), failing('retry')],
    ['changed, transcribed', () => db.run("UPDATE receipt SET status = 'draft' WHERE id = 'a'"), OK],
    ['changed, failed', () => db.run("UPDATE receipt SET status = 'draft' WHERE id = 'a'"), failing('permanent')],
  ])('%s: the result is dropped and the next receipt is sent', async (_, change, result) => {
    await addPending('a');
    await addPending('b');
    const { run, deps, messages, sent } = setUp();
    deps.transcribe.mockImplementationOnce(async () => {
      await change();
      return result;
    });
    await run();
    expect(sent()).toEqual(['a.jpg', 'b.jpg']);
    expect((await getReceipt(db, 'a'))?.transcript ?? null).toBeNull();
    expect(await row('b')).toMatchObject({ status: 'done' });
    expect(messages()).toEqual([]);
  });
});

describe('database errors', () => {
  it('a transcript saved despite the error is kept and nothing is reported', async () => {
    await addPending('a');
    await addPending('b');
    let thrown = false;
    let saves = 0;
    const counting = spying((sql) => {
      if (SAVES_TRANSCRIPT.test(sql)) saves += 1;
    });
    const committing: Db = {
      ...counting,
      tx: async (fn) => {
        const result = await counting.tx(fn);
        if (!thrown && (result as unknown) === 'done') {
          thrown = true;
          throw new Error('after COMMIT');
        }
        return result;
      },
    };
    const { run, messages, sent } = setUp({ db: committing });
    await run();
    expect(thrown).toBe(true);
    expect(saves).toBe(2);
    expect(sent()).toEqual(['a.jpg', 'b.jpg']);
    expect(await row('a')).toEqual({ status: 'done', attempts: 0, error: null });
    expect(await row('b')).toMatchObject({ status: 'done' });
    expect(messages()).toEqual([]);
  });

  it('saving is tried twice with the same transcript', async () => {
    await addPending('a');
    const { run, messages, sent } = setUp({ db: breaking(SAVES_TRANSCRIPT, 1) });
    await run();
    expect(sent()).toEqual(['a.jpg']);
    expect(await row('a')).toEqual({ status: 'done', attempts: 0, error: null });
    expect(messages()).toEqual([]);
  });

  it('saving is tried again even when the status cannot be read', async () => {
    await addPending('a');
    let locked = false;
    const broken = spying((sql) => {
      if (SAVES_TRANSCRIPT.test(sql) && !locked) {
        locked = true;
        throw new Error('database is locked');
      }
      if (locked && READS_STATUS.test(sql)) throw new Error('database is locked');
    });
    const { run, sent } = setUp({ db: broken });
    await run();
    expect(locked).toBe(true);
    expect(sent()).toEqual(['a.jpg']);
    expect(await row('a')).toMatchObject({ status: 'done' });
  });

  it('a transcript that cannot be saved is an error and is not sent again', async () => {
    await addPending('a');
    await addPending('b');
    const { run, sent } = setUp({ db: breaking(SAVES_TRANSCRIPT, 2) });
    await run();
    await resetInterrupted(db);
    await run();
    expect(sent()).toEqual(['a.jpg', 'b.jpg']);
    expect(await row('a')).toEqual({ status: 'error', attempts: 0, error: SAVE_MESSAGE });
    expect(await row('b')).toMatchObject({ status: 'done' });
  });

  it('when not even the failure can be saved, the run ends with a message', async () => {
    await addPending('a');
    await addPending('b');
    const { run, sent, states, deps } = setUp({ db: breaking(SAVES_FAILURE, 9) });
    deps.transcribe.mockImplementation(async () => {
      void run();
      return failing('retry');
    });
    await run();
    expect(sent()).toEqual(['a.jpg']);
    expect(states.at(-1)).toEqual({ running: false, message: DB_MESSAGE });
  });

  it('when the waiting receipt cannot be read, the run ends with a message', async () => {
    await addPending('a');
    const { run, sent, states } = setUp({ db: breaking(/SET status = 'processing'/, 1) });
    await run();
    expect(sent()).toEqual([]);
    expect(states.at(-1)).toEqual({ running: false, message: DB_MESSAGE });
    await run();
    expect(sent()).toEqual(['a.jpg']);
  });
});

describe('shrinking before sending', () => {
  it('switches the receipt to the smaller photo, then deletes the original, then sends', async () => {
    await addPending('a', ['1.jpg', '2.jpg']);
    const { run, deps } = setUp();
    const order: string[] = [];
    deps.shrinkPhoto.mockImplementation(async (file) => {
      expect(await row('a')).toMatchObject({ status: 'processing' });
      return file === '1.jpg' ? 'small.jpg' : null;
    });
    deps.deletePhoto.mockImplementation(async (file) => {
      expect((await getReceipt(db, 'a'))?.files).toEqual(['small.jpg', '2.jpg']);
      order.push(`delete ${file}`);
      return undefined;
    });
    deps.transcribe.mockImplementation(async () => {
      order.push('send');
      return OK;
    });
    await run();
    expect(order).toEqual(['delete 1.jpg', 'send']);
    expect(deps.transcribe.mock.calls[0][0]).toEqual(['data of small.jpg', 'data of 2.jpg']);
  });

  it('is not done without an API key', async () => {
    await addPending('a');
    const { run, deps } = setUp();
    deps.getApiKey.mockResolvedValue(null);
    await run();
    expect(deps.shrinkPhoto).not.toHaveBeenCalled();
  });

  it('uses the original when the receipt cannot be switched', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp({ db: breaking(/UPDATE photo/, 1) });
    deps.shrinkPhoto.mockResolvedValue('small.jpg');
    await run();
    expect(sent()).toEqual(['a.jpg']);
    expect(await getReceipt(db, 'a')).toMatchObject({ status: 'done', files: ['a.jpg'] });
    expect(deps.deletePhoto).not.toHaveBeenCalledWith('a.jpg');
  });

  it('uses the smaller photo when the switch is saved despite an error', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp({
      db: {
        ...db,
        all: async <T>(sql: string, params?: SqlValue[]) => {
          const rows = await db.all<T>(sql, params);
          if (sql.includes('UPDATE photo')) throw new Error('after COMMIT');
          return rows;
        },
      },
    });
    deps.shrinkPhoto.mockResolvedValue('small.jpg');
    await run();
    expect(sent()).toEqual(['small.jpg']);
    expect(deps.deletePhoto).not.toHaveBeenCalledWith('small.jpg');
  });

  it('uses the original when shrinking fails', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp();
    deps.shrinkPhoto.mockRejectedValue(new Error('bug'));
    await run();
    expect(sent()).toEqual(['a.jpg']);
  });

  it('a failure to delete the original does not matter', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp();
    deps.shrinkPhoto.mockResolvedValue('small.jpg');
    deps.deletePhoto.mockRejectedValue(new Error('busy'));
    await run();
    expect(sent()).toEqual(['small.jpg']);
  });

  it.each([
    ['deleted', () => deleteReceipt(db, 'a')],
    ['changed', () => db.run("UPDATE receipt SET status = 'draft' WHERE id = 'a'")],
  ])('a receipt %s meanwhile is not sent and leaves nothing behind', async (_, change) => {
    await addPending('a');
    await addPending('b');
    const { run, deps, sent, messages } = setUp();
    deps.shrinkPhoto.mockImplementationOnce(async () => {
      await change();
      return 'small.jpg';
    });
    await run();
    expect(sent()).toEqual(['b.jpg']);
    expect(deps.deletePhoto.mock.calls).toEqual([['small.jpg']]);
    expect(await db.all("SELECT * FROM photo WHERE file = 'small.jpg'")).toEqual([]);
    expect(messages()).toEqual([]);
  });

  it('a receipt deleted while its small photo is examined is not sent', async () => {
    await addPending('a');
    const { run, deps, sent } = setUp();
    deps.shrinkPhoto.mockImplementationOnce(async () => {
      await deleteReceipt(db, 'a');
      return null;
    });
    await run();
    expect(sent()).toEqual([]);
  });

  it('a crash counts as an attempt: the third one ends in an error with the photo kept', async () => {
    await addPending('a');
    for (let start = 1; start <= 3; start += 1) {
      const { run, deps } = setUp();
      const shrinking = new Promise<void>((resolve) => {
        deps.shrinkPhoto.mockImplementation(() => {
          resolve();
          return new Promise(() => undefined);
        });
      });
      void run();
      await shrinking;
      await resetInterrupted(db);
    }
    expect(await getReceipt(db, 'a')).toMatchObject({ status: 'error', files: ['a.jpg'] });
  });
});

describe('subscribe', () => {
  it('gets the state at once and after each receipt', async () => {
    await addPending('a');
    await addPending('b');
    const { run, states } = setUp();
    expect(states).toEqual([{ running: false, message: null }]);
    await run();
    expect(states.map((state) => state.running)).toEqual([false, true, true, true, false]);
  });

  it('gets a new object every time', async () => {
    await addPending('a');
    await addPending('b');
    const { run, states } = setUp();
    await run();
    expect(new Set(states).size).toBe(states.length);
  });

  it('run() called on the last state of a run starts another one', async () => {
    const { run, subscribe, sent } = setUp();
    let ran = false;
    let next: Promise<void> | undefined;
    subscribe(({ running }) => {
      if (ran && !running) next ??= addPending('a').then(run);
      ran = running;
    });
    await run();
    await next;
    expect(sent()).toEqual(['a.jpg']);
  });

  it('run() called directly on the last state sends what waits', async () => {
    await addPending('a');
    const { run, subscribe, deps, sent } = setUp();
    deps.transcribe.mockResolvedValueOnce(failing('offline'));
    let ran = false;
    let next: Promise<void> | undefined;
    subscribe(({ running }) => {
      if (ran && !running) next ??= run();
      ran = running;
    });
    const first = run();
    await first;
    expect(next).not.toBe(first);
    await next;
    expect(sent()).toEqual(['a.jpg', 'a.jpg']);
    expect(await row('a')).toMatchObject({ status: 'done' });
  });

  it('stops after unsubscribing', async () => {
    const { run, subscribe } = setUp();
    const listener = jest.fn();
    subscribe(listener)();
    await run();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('a listener that throws does not stop the queue', async () => {
    await addPending('a');
    const { run, subscribe, states } = setUp();
    subscribe(() => {
      throw new Error('broken screen');
    });
    const last = jest.fn();
    subscribe(last);
    await run();
    expect(await row('a')).toMatchObject({ status: 'done' });
    expect(last).toHaveBeenLastCalledWith({ running: false, message: null });
    expect(states.at(-1)).toEqual({ running: false, message: null });
  });

  it('a listener may call run()', async () => {
    await addPending('a');
    const { run, subscribe, sent } = setUp();
    let calls = 0;
    subscribe(() => {
      if (++calls < 5) void run();
    });
    await run();
    expect(sent()).toEqual(['a.jpg']);
  });
});

describe('keeping the display on', () => {
  it.each([
    ['a success', () => Promise.resolve(OK)],
    ['offline', () => Promise.resolve(failing('offline'))],
    ['an exception', () => Promise.reject(new Error('bug'))],
  ])('is released after %s', async (_, transcribe) => {
    await addPending('a');
    const { run, deps } = setUp();
    deps.transcribe.mockImplementation(async () => {
      expect(deps.keepAwake.on).toHaveBeenCalledTimes(1);
      expect(deps.keepAwake.off).not.toHaveBeenCalled();
      return transcribe();
    });
    await run();
    await new Promise(setImmediate);
    expect(deps.keepAwake.off).toHaveBeenCalledTimes(1);
  });

  it('is released after a database error', async () => {
    const { run, deps } = setUp({ db: breaking(/./, 1) });
    await run();
    await new Promise(setImmediate);
    expect(deps.keepAwake.off).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('no activity'))],
    [
      'throws',
      () => {
        throw new Error('no activity');
      },
    ],
    ['never ends', () => new Promise<undefined>(() => undefined)],
  ])('does not matter when it %s', async (_, broken) => {
    await addPending('a');
    const { run, deps } = setUp();
    deps.keepAwake.on.mockImplementation(broken);
    deps.keepAwake.off.mockImplementation(broken);
    await run();
    expect(await row('a')).toMatchObject({ status: 'done' });
  });

  it('turning on that never ends does not block the next run', async () => {
    const { run, deps } = setUp();
    deps.keepAwake.on.mockReturnValueOnce(new Promise(() => undefined));
    await run();
    await run();
    await new Promise(setImmediate);
    expect(deps.keepAwake.on).toHaveBeenCalledTimes(2);
    expect(deps.keepAwake.off).toHaveBeenCalledTimes(1);
  });
});
