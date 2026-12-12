import { claimNext, countPending, createDraft, addPhoto, getReceipt, listDrafts, saveFailure, saveTranscript } from '../data/receipts';
import { makeReceipt } from '../core/testReceipt';
import type { Db } from '../data/db';
import { openTestDb } from '../data/test-db';
import { CameraError } from '../queue/camera';
import type { Photographed } from '../queue/camera';
import type { WakeReport } from '../queue/wake';
import type { QueueState } from '../queue/queue';
import { BackupError } from '../transfer/backup';
import type { ImportPlan } from '../transfer/backup';
import { makePlan } from '../transfer/testBackup';
import type { ImportResult, Progress } from '../transfer/transfer';
import { createSession } from './session';
import type { ChosenBackup } from './session';

const IDLE: QueueState = { running: false, message: null };
const QUIET: WakeReport = { message: null, unsaved: null };
const taken = (draftId: string): Photographed => ({ draftId, rescued: false });
const RELEASE_MS = 5000;

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise(setImmediate);
};

let db: Db;
beforeEach(async () => {
  db = await openTestDb();
});
afterEach(() => {
  jest.useRealTimers();
});

const setUp = () => {
  let publish: (state: QueueState) => void = () => undefined;
  const app = {
    db,
    wake: jest.fn<Promise<WakeReport>, []>().mockResolvedValue(QUIET),
    subscribe: jest.fn((listener: (state: QueueState) => void) => {
      publish = listener;
      listener(IDLE);
      return () => undefined;
    }),
    takePhoto: jest.fn<Promise<Photographed | null>, [string | null]>().mockResolvedValue(null),
    deletePhoto: jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined),
    photoUri: (name: string) => `file:///${name}`,
  };
  const keys = {
    load: jest.fn<Promise<string | null>, []>().mockResolvedValue('stored-key'),
    save: jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined),
    remove: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    check: jest.fn<Promise<'ok' | 'invalid' | 'offline'>, [string]>().mockResolvedValue('ok'),
  };
  const backups = {
    exportBackup: jest.fn<Promise<number>, [Progress]>().mockResolvedValue(3),
    chooseBackup: jest.fn<Promise<ChosenBackup | null>, [Progress]>().mockResolvedValue(null),
  };
  const session = createSession(app, keys, backups);
  return { app, keys, backups, session, queue: (state: QueueState) => publish(state), messages: () => session.getState().messages };
};

const draft = async (id: string) => {
  await createDraft(db, id, '2026-03-20T12:00:00');
  await addPhoto(db, id, `${id}-1.jpg`);
  await addPhoto(db, id, `${id}-2.jpg`);
};

describe('start', () => {
  it('subscribes and wakes once, and reads whether there is a key', async () => {
    const { app, session } = setUp();
    session.start();
    await settle();
    expect(app.subscribe).toHaveBeenCalledTimes(1);
    expect(app.wake).toHaveBeenCalledTimes(1);
    expect(session.getState().key).toBe('saved');
  });

  it.each([
    [() => Promise.resolve(null), 'missing'],
    [() => Promise.resolve(''), 'missing'],
    [() => Promise.reject(new Error('locked')), 'unreadable'],
  ])('%s is a key that is %s', async (load, expected) => {
    const { keys, session } = setUp();
    keys.load.mockImplementation(load);
    session.start();
    await settle();
    expect(session.getState().key).toBe(expected);
  });
});

describe('subscribe', () => {
  it('tells about every change until unsubscribed', () => {
    const { session, queue } = setUp();
    session.start();
    const listener = jest.fn();
    const unsubscribe = session.subscribe(listener);
    queue({ running: true, message: null });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    queue(IDLE);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('every queue state, even an equal one, makes the screens load again', () => {
    const { session, queue } = setUp();
    session.start();
    const { revision } = session.getState();
    queue(IDLE);
    queue(IDLE);
    expect(session.getState().revision).toBe(revision + 2);
  });
});

describe('messages', () => {
  it('of the queue stays until the next state', () => {
    const { session, queue, messages } = setUp();
    session.start();
    queue({ running: false, message: 'Nejde se připojit k internetu.' });
    expect(messages().queue).toBe('Nejde se připojit k internetu.');
    queue({ running: true, message: null });
    expect(messages().queue).toBeNull();
  });

  it('closed by the user are gone, the others stay', () => {
    const { app, session, queue, messages } = setUp();
    app.wake.mockResolvedValue({ message: 'x', unsaved: null });
    session.start();
    queue({ running: false, message: 'q' });
    session.dismiss('queue');
    expect(messages().queue).toBeNull();
  });

  it('what wake returns stays although a later wake has nothing to say', async () => {
    const { app, session, messages } = setUp();
    app.wake.mockResolvedValueOnce({ message: 'Poslední fotka se neuložila.', unsaved: null });
    await session.wake();
    await session.wake();
    expect(messages().rescue).toBe('Poslední fotka se neuložila.');
  });

  it('about a photo not saved yet goes once a later wake no longer reports it', async () => {
    const { app, session, messages } = setUp();
    app.wake.mockResolvedValueOnce({ message: null, unsaved: 'Zatím neuložena.' });
    await session.wake();
    expect(messages().unsaved).toBe('Zatím neuložena.');
    app.wake.mockRejectedValueOnce(new Error('x'));
    await session.wake();
    expect(messages().unsaved).toBe('Zatím neuložena.');
    await session.wake();
    expect(messages().unsaved).toBeNull();
  });

  it('about a photo not saved yet goes once a photo was taken, the earlier one is saved then', async () => {
    const { app, session, messages } = setUp();
    app.wake.mockResolvedValueOnce({ message: null, unsaved: 'Zatím neuložena.' });
    await session.wake();
    await session.takePhoto(null);
    expect(messages().unsaved).toBeNull();
  });

  it('what wake rejects with is Czech and stays until a wake succeeds', async () => {
    const { app, session, messages } = setUp();
    app.wake.mockRejectedValueOnce(new Error('SQLITE_IOERR'));
    await session.wake();
    expect(messages().wake).toBe('Data v telefonu nejde načíst. Účtenky se teď neodesílají.');
    expect(session.getState().revision).toBe(1);
    await session.wake();
    expect(messages().wake).toBeNull();
  });

  it('a wake makes the screens load again, it may have rescued a draft', async () => {
    const { session } = setUp();
    const { revision } = session.getState();
    await session.wake();
    expect(session.getState().revision).toBeGreaterThan(revision);
  });
});

describe('takePhoto', () => {
  it('two taps open the camera once', async () => {
    const { app, session } = setUp();
    const camera = deferred<Photographed | null>();
    app.takePhoto.mockReturnValue(camera.promise);
    void session.takePhoto(null);
    void session.takePhoto(null);
    expect(app.takePhoto).toHaveBeenCalledTimes(1);
    expect(session.getState().photographing).toBe(true);
    camera.resolve(taken('a'));
    await settle();
    expect(session.getState().photographing).toBe(false);
    void session.takePhoto('a');
    expect(app.takePhoto).toHaveBeenCalledTimes(2);
  });

  it('goes on with the returned draft, not with the one it was called for', async () => {
    const { app, session } = setUp();
    app.takePhoto.mockResolvedValue(taken('other'));
    await session.takePhoto('a');
    expect(session.getState().photographedDraftId).toBe('other');
  });

  it.each([null, 'b'])('for %s that rescued an earlier photo says so and asks about no draft', async (draftId) => {
    const { app, session, messages } = setUp();
    app.takePhoto.mockResolvedValueOnce(taken('b'));
    await session.takePhoto('b');
    app.takePhoto.mockResolvedValueOnce({ draftId: 'a', rescued: true });
    await session.takePhoto(draftId);
    expect(messages().camera).toContain('Našla se dřívější fotka');
    expect(session.getState().photographedDraftId).toBeNull();
  });

  it('without a photo claims nothing', async () => {
    const { session, messages } = setUp();
    await session.takePhoto(null);
    expect(session.getState().photographedDraftId).toBeNull();
    expect(messages().camera).toBeNull();
    expect(await listDrafts(db)).toEqual([]);
  });

  it.each([
    [new CameraError('Vyfoťte ji znovu.'), 'Vyfoťte ji znovu.'],
    [new Error('ENOSPC'), 'Fotku se nepodařilo uložit. Zkuste to prosím znovu.'],
  ])('%s is shown and the camera can be opened again', async (error, expected) => {
    const { app, session, messages } = setUp();
    app.takePhoto.mockRejectedValueOnce(error);
    await session.takePhoto(null);
    expect(messages().camera).toBe(expected);
    expect(session.getState().photographing).toBe(false);
  });

  it('an error stays when the user does something else', async () => {
    const { app, session, messages } = setUp();
    app.takePhoto.mockRejectedValueOnce(new CameraError('Vyfoťte ji znovu.'));
    await session.takePhoto(null);
    await session.retry('gone');
    expect(messages().camera).toBe('Vyfoťte ji znovu.');
    await session.takePhoto(null);
    expect(messages().camera).toBeNull();
  });

  it('meanwhile a draft cannot be finished, the photo would miss it', async () => {
    const { app, session } = setUp();
    await draft('a');
    app.takePhoto.mockReturnValue(new Promise(() => undefined));
    void session.takePhoto('a');
    await session.finishDraft('a');
    await session.remove('a');
    expect(await listDrafts(db)).toHaveLength(1);
  });
});

describe('a camera that never answers', () => {
  const hang = () => {
    jest.useFakeTimers();
    const all = setUp();
    all.app.takePhoto.mockReturnValueOnce(new Promise(() => undefined));
    void all.session.takePhoto(null);
    return all;
  };

  it('can be opened again some time after the return to the app', () => {
    const { app, session } = hang();
    session.onAppState('background');
    session.onAppState('active');
    jest.advanceTimersByTime(RELEASE_MS - 1);
    expect(session.getState().photographing).toBe(true);
    jest.advanceTimersByTime(1);
    expect(session.getState().photographing).toBe(false);
    void session.takePhoto(null);
    expect(app.takePhoto).toHaveBeenCalledTimes(2);
  });

  it('is waited for while the camera is in front', () => {
    const { session } = hang();
    session.onAppState('active');
    session.onAppState('background');
    jest.advanceTimersByTime(RELEASE_MS);
    expect(session.getState().photographing).toBe(true);
  });

  it('is not confused with one opened right after the return to the app', () => {
    jest.useFakeTimers();
    const { app, session } = setUp();
    app.takePhoto.mockReturnValue(new Promise(() => undefined));
    session.onAppState('active');
    void session.takePhoto(null);
    jest.advanceTimersByTime(RELEASE_MS);
    expect(session.getState().photographing).toBe(true);
  });

  it('that answers in time does not release the next one later', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const { app, session } = setUp();
    const answer = deferred<Photographed | null>();
    app.takePhoto.mockReturnValueOnce(answer.promise).mockReturnValueOnce(new Promise(() => undefined));
    void session.takePhoto(null);
    session.onAppState('active');
    answer.resolve(null);
    await settle();
    void session.takePhoto(null);
    jest.advanceTimersByTime(RELEASE_MS);
    expect(session.getState().photographing).toBe(true);
  });

  it('and answers late does not release the next one', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const { app, session } = setUp();
    const late = deferred<Photographed | null>();
    app.takePhoto.mockReturnValueOnce(late.promise).mockReturnValueOnce(new Promise(() => undefined));
    void session.takePhoto(null);
    session.onAppState('active');
    jest.advanceTimersByTime(RELEASE_MS);
    void session.takePhoto(null);
    late.resolve(null);
    await settle();
    expect(session.getState().photographing).toBe(true);
  });
});

describe('onAppState', () => {
  it('wakes on every return to the foreground only', () => {
    const { app, session } = setUp();
    session.onAppState('background');
    session.onAppState('inactive');
    expect(app.wake).not.toHaveBeenCalled();
    session.onAppState('active');
    session.onAppState('active');
    expect(app.wake).toHaveBeenCalledTimes(2);
  });
});

describe('actions', () => {
  const addError = async (id: string) => {
    await draft(id);
    await db.run("UPDATE receipt SET status = 'pending' WHERE id = ?", [id]);
    await claimNext(db, []);
    await saveFailure(db, id, 'x', 'permanent');
  };

  it('finishDraft sends it', async () => {
    const { app, session } = setUp();
    await draft('a');
    await session.finishDraft('a');
    expect(await listDrafts(db)).toEqual([]);
    expect(await countPending(db)).toBe(1);
    expect(app.wake).toHaveBeenCalledTimes(1);
  });

  it('retry sends it again', async () => {
    const { app, session } = setUp();
    await addError('a');
    await session.retry('a');
    expect((await getReceipt(db, 'a'))?.status).toBe('pending');
    expect(app.wake).toHaveBeenCalledTimes(1);
  });

  it('two taps do it once, without an error', async () => {
    const { app, session, messages } = setUp();
    await addError('a');
    await Promise.all([session.retry('a'), session.retry('a')]);
    expect(app.wake).toHaveBeenCalledTimes(1);
    expect(messages().action).toBeNull();
    expect(session.getState().busy).toBe(false);
  });

  it('one that is not allowed any more says so and sends nothing', async () => {
    const { app, session, messages } = setUp();
    await session.retry('gone');
    expect(messages().action).toBe('S účtenkou to teď nejde udělat.');
    expect(app.wake).not.toHaveBeenCalled();
  });

  it('a database error is not shown in English; the next action replaces the message', async () => {
    const { session, messages } = setUp();
    await draft('a');
    const tx = jest.spyOn(db, 'tx').mockRejectedValueOnce(new Error('SQLITE_FULL'));
    await session.remove('a');
    expect(messages().action).toBe('Nepodařilo se to. Zkuste to prosím znovu.');
    tx.mockRestore();
    await session.remove('a');
    expect(messages().action).toBeNull();
  });

  it('remove deletes the receipt, then all its photos', async () => {
    const { app, session } = setUp();
    await draft('a');
    const seen: number[] = [];
    app.deletePhoto.mockImplementation(async () => {
      seen.push((await listDrafts(db)).length);
    });
    await session.remove('a');
    expect(app.deletePhoto.mock.calls).toEqual([['a-1.jpg'], ['a-2.jpg']]);
    expect(seen).toEqual([0, 0]);
  });

  it('a receipt that could not be deleted keeps its photos', async () => {
    const { app, session } = setUp();
    await draft('a');
    jest.spyOn(db, 'tx').mockRejectedValueOnce(new Error('x'));
    await session.remove('a');
    expect(app.deletePhoto).not.toHaveBeenCalled();
  });

  it('confirm and notDuplicate change the receipt', async () => {
    const { session } = setUp();
    for (const id of ['a', 'b']) {
      await draft(id);
      await db.run("UPDATE receipt SET status = 'pending' WHERE id = ?", [id]);
      await claimNext(db, []);
      await saveTranscript(db, id, makeReceipt(), {
        findings: [{ check: 'x', text: 'x', severity: 'error' }],
        skipped: [],
      });
    }
    await session.confirm('a');
    expect((await getReceipt(db, 'a'))?.status).toBe('done');
    expect((await getReceipt(db, 'b'))?.duplicateOf).toBe('a');
    await session.notDuplicate('b');
    expect((await getReceipt(db, 'b'))?.duplicateOf).toBeNull();
  });

  it('make the screens load again', async () => {
    const { session } = setUp();
    await draft('a');
    const { revision } = session.getState();
    await session.remove('a');
    expect(session.getState().revision).toBeGreaterThan(revision);
  });

  it.each<[string, (session: ReturnType<typeof setUp>['session']) => Promise<void>]>([
    ['an action', (session) => session.retry('gone')],
    ['a photo', (session) => session.takePhoto(null)],
  ])('%s tells the screens which revision has to be loaded before its buttons work again', async (_, act) => {
    const { session } = setUp();
    await act(session);
    const { revision, actionRevision } = session.getState();
    expect(actionRevision).toBe(revision);
    await session.wake();
    expect(session.getState().actionRevision).toBe(actionRevision);
  });
});

describe('key', () => {
  const KEY = 'sk-test';

  it('that works is saved without spaces around and receipts are sent', async () => {
    const { app, keys, session } = setUp();
    expect(await session.submitKey(` ${KEY}\n`)).toBe(true);
    expect(keys.check).toHaveBeenCalledWith(KEY);
    expect(keys.save).toHaveBeenCalledWith(KEY);
    expect(session.getState()).toMatchObject({ key: 'saved', keyResult: 'saved' });
    expect(app.wake).toHaveBeenCalledTimes(1);
  });

  it('that is invalid is not saved, the old one stays', async () => {
    const { app, keys, session } = setUp();
    session.start();
    await settle();
    app.wake.mockClear();
    keys.check.mockResolvedValue('invalid');
    expect(await session.submitKey(KEY)).toBe(false);
    expect(keys.save).not.toHaveBeenCalled();
    expect(session.getState()).toMatchObject({ key: 'saved', keyResult: 'invalid' });
    expect(app.wake).not.toHaveBeenCalled();
  });

  it('that could not be verified is saved only when the user says so', async () => {
    const { keys, session } = setUp();
    keys.check.mockResolvedValue('offline');
    expect(await session.submitKey(KEY)).toBe(false);
    expect(keys.save).not.toHaveBeenCalled();
    expect(session.getState().keyResult).toBe('unverified');
    expect(await session.saveUnverifiedKey(` ${KEY}\n`)).toBe(true);
    expect(keys.save).toHaveBeenCalledWith(KEY);
    expect(session.getState()).toMatchObject({ key: 'saved', keyResult: 'savedUnverified' });
  });

  it('is saved unverified only after an attempt to verify it', async () => {
    const { keys, session } = setUp();
    keys.check.mockResolvedValue('offline');
    await session.submitKey(KEY);
    session.forgetKeyResult();
    expect(await session.saveUnverifiedKey('another')).toBe(false);
    expect(keys.save).not.toHaveBeenCalled();
  });

  it('that is blank is not even checked', async () => {
    const { keys, session } = setUp();
    expect(await session.submitKey('  ')).toBe(false);
    expect(keys.check).not.toHaveBeenCalled();
  });

  it('submitted twice is checked once; its result is not forgotten meanwhile', async () => {
    const { keys, session } = setUp();
    const check = deferred<'ok'>();
    keys.check.mockReturnValue(check.promise);
    const first = session.submitKey(KEY);
    expect(await session.submitKey(KEY)).toBe(false);
    session.forgetKeyResult();
    expect(session.getState().keyResult).toBe('checking');
    check.resolve('ok');
    expect(await first).toBe(true);
    expect(keys.check).toHaveBeenCalledTimes(1);
  });

  it('that cannot be stored is reported and nothing is claimed', async () => {
    const { app, keys, session } = setUp();
    keys.load.mockResolvedValue(null);
    session.start();
    await settle();
    app.wake.mockClear();
    keys.save.mockRejectedValue(new Error('keystore'));
    expect(await session.submitKey(KEY)).toBe(false);
    expect(session.getState()).toMatchObject({ key: 'missing', keyResult: 'notSaved' });
    expect(app.wake).not.toHaveBeenCalled();
  });

  it('can be removed', async () => {
    const { session } = setUp();
    await session.removeKey();
    expect(session.getState()).toMatchObject({ key: 'missing', keyResult: 'removed' });
  });

  it('that cannot be removed stays', async () => {
    const { keys, session } = setUp();
    session.start();
    await settle();
    keys.remove.mockRejectedValue(new Error('keystore'));
    await session.removeKey();
    expect(session.getState()).toMatchObject({ key: 'saved', keyResult: 'notRemoved' });
  });

  it('never stands in the state', async () => {
    const { session } = setUp();
    await session.submitKey(KEY);
    expect(JSON.stringify(session.getState())).not.toContain(KEY);
  });
});

describe('backup', () => {
  const twoNew = () => makePlan({ fresh: 2, paid: 1, skipped: 1 });
  const chosen = (chosenPlan: ImportPlan = twoNew()) => ({
    plan: chosenPlan,
    importIt: jest.fn<Promise<ImportResult>, [Progress]>().mockResolvedValue({ added: 2, skipped: 1, paid: 1 }),
    discard: jest.fn(),
  });

  it('exports with progress and says how many receipts it holds', async () => {
    const { backups, session } = setUp();
    const exporting = deferred<number>();
    backups.exportBackup.mockReturnValue(exporting.promise);
    const done = session.exportBackup();
    expect(session.getState().transfer.busy).toBe(true);
    backups.exportBackup.mock.calls[0][0](1, 4);
    expect(session.getState().transfer.text).toBe('Připravuji zálohu… 25 %');
    void session.exportBackup();
    exporting.resolve(3);
    await done;
    expect(backups.exportBackup).toHaveBeenCalledTimes(1);
    expect(session.getState().transfer).toEqual({ busy: false, plan: null, text: 'Záloha je připravená. Účtenek v ní: 3.' });
  });

  it('says why an export failed, in Czech', async () => {
    const { backups, session } = setUp();
    backups.exportBackup.mockRejectedValueOnce(new BackupError('Záloha je příliš velká.'));
    await session.exportBackup();
    expect(session.getState().transfer.text).toBe('Záloha je příliš velká.');
    backups.exportBackup.mockRejectedValueOnce(new Error('ENOSPC'));
    await session.exportBackup();
    expect(session.getState().transfer).toMatchObject({ busy: false, text: 'Zálohu se nepodařilo vytvořit.' });
  });

  it('imports only after the user confirms what will happen, then sends', async () => {
    const { app, backups, session } = setUp();
    const backup = chosen();
    backups.chooseBackup.mockResolvedValue(backup);
    await session.chooseBackup();
    expect(session.getState().transfer).toMatchObject({ busy: false, plan: backup.plan });
    expect(backup.importIt).not.toHaveBeenCalled();
    const before = session.getState().revision;
    await session.confirmImport();
    expect(backup.importIt).toHaveBeenCalledTimes(1);
    expect(session.getState().transfer).toEqual({
      busy: false,
      plan: null,
      text: 'Import je hotový. Přidáno: 2. Přeskočeno, už v aplikaci: 1. Pošle se k placenému přepisu: 1.',
    });
    expect(session.getState().revision).toBeGreaterThan(before);
    expect(app.wake).toHaveBeenCalledTimes(1);
  });

  it('confirmed twice imports once', async () => {
    const { backups, session } = setUp();
    const backup = chosen();
    backups.chooseBackup.mockResolvedValue(backup);
    await session.chooseBackup();
    await Promise.all([session.confirmImport(), session.confirmImport()]);
    expect(backup.importIt).toHaveBeenCalledTimes(1);
  });

  it('cancelled imports nothing and lets the file go', async () => {
    const { backups, session } = setUp();
    const backup = chosen();
    backups.chooseBackup.mockResolvedValue(backup);
    await session.chooseBackup();
    session.cancelImport();
    expect(backup.discard).toHaveBeenCalledTimes(1);
    expect(session.getState().transfer).toEqual({ busy: false, plan: null, text: null });
    await session.confirmImport();
    expect(backup.importIt).not.toHaveBeenCalled();
  });

  it('does not ask when nothing is new', async () => {
    const { app, backups, session } = setUp();
    const backup = chosen(makePlan({ fresh: 0, skipped: 3 }));
    backups.chooseBackup.mockResolvedValue(backup);
    await session.chooseBackup();
    expect(backup.discard).toHaveBeenCalledTimes(1);
    expect(session.getState().transfer).toEqual({
      busy: false,
      plan: null,
      text: 'Všechny účtenky ze zálohy už v aplikaci jsou. Nic se nepřidalo.',
    });
    expect(app.wake).not.toHaveBeenCalled();
  });

  it('says nothing when no file was chosen', async () => {
    const { session } = setUp();
    await session.chooseBackup();
    expect(session.getState().transfer).toEqual({ busy: false, plan: null, text: null });
  });

  it('says why a file was refused', async () => {
    const { backups, session } = setUp();
    backups.chooseBackup.mockRejectedValue(new BackupError('Soubor není záloha Účtenkáře nebo je poškozený.'));
    await session.chooseBackup();
    expect(session.getState().transfer.text).toBe('Soubor není záloha Účtenkáře nebo je poškozený.');
  });

  it('says that nothing changed when the import failed', async () => {
    const { app, backups, session } = setUp();
    const backup = chosen();
    backup.importIt.mockRejectedValue(new Error('disk full'));
    backups.chooseBackup.mockResolvedValue(backup);
    await session.chooseBackup();
    await session.confirmImport();
    expect(session.getState().transfer).toEqual({
      busy: false,
      plan: null,
      text: 'Import se nepodařil. Data v aplikaci zůstala beze změny.',
    });
    expect(app.wake).not.toHaveBeenCalled();
  });

  it('shows the progress of the check and of the import', async () => {
    const { backups, session } = setUp();
    const backup = chosen();
    backups.chooseBackup.mockImplementation(async (onProgress) => {
      onProgress(1, 2);
      expect(session.getState().transfer).toMatchObject({ busy: true, text: 'Kontroluji zálohu… 50 %' });
      return backup;
    });
    backup.importIt.mockImplementation(async (onProgress) => {
      onProgress(0, 0);
      expect(session.getState().transfer).toMatchObject({ busy: true, text: 'Importuji…' });
      return { added: 2, skipped: 1, paid: 0 };
    });
    await session.chooseBackup();
    await session.confirmImport();
    expect(session.getState().transfer.text).toBe('Import je hotový. Přidáno: 2. Přeskočeno, už v aplikaci: 1.');
  });

  it('cannot start an export while an import waits for the answer', async () => {
    const { backups, session } = setUp();
    backups.chooseBackup.mockResolvedValue(chosen());
    await session.chooseBackup();
    await session.exportBackup();
    await session.chooseBackup();
    expect(backups.exportBackup).not.toHaveBeenCalled();
    expect(backups.chooseBackup).toHaveBeenCalledTimes(1);
  });

  it('says that it loads the file while the picker copies it', async () => {
    const { backups, session } = setUp();
    backups.chooseBackup.mockImplementation(async () => {
      expect(session.getState().transfer).toEqual({ busy: true, plan: null, text: 'Načítám soubor…' });
      return null;
    });
    await session.chooseBackup();
    expect(backups.chooseBackup).toHaveBeenCalledTimes(1);
    expect(session.getState().transfer).toEqual({ busy: false, plan: null, text: null });
  });

  it('imports a second file after the first one', async () => {
    const { backups, session } = setUp();
    const first = chosen();
    const second = chosen(makePlan({ fresh: 1 }));
    backups.chooseBackup.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await session.chooseBackup();
    await session.confirmImport();
    await session.chooseBackup();
    expect(session.getState().transfer).toMatchObject({ busy: false, plan: second.plan });
    await session.confirmImport();
    expect(first.importIt).toHaveBeenCalledTimes(1);
    expect(second.importIt).toHaveBeenCalledTimes(1);
  });

  it('cannot cancel an import that runs', async () => {
    const { backups, session } = setUp();
    const backup = chosen();
    const importing = deferred<ImportResult>();
    backup.importIt.mockReturnValue(importing.promise);
    backups.chooseBackup.mockResolvedValue(backup);
    await session.chooseBackup();
    const done = session.confirmImport();
    session.cancelImport();
    expect(backup.discard).not.toHaveBeenCalled();
    expect(session.getState().transfer).toMatchObject({ busy: true, text: 'Importuji…' });
    importing.resolve({ added: 2, skipped: 1, paid: 0 });
    await done;
    expect(session.getState().transfer.text).toBe('Import je hotový. Přidáno: 2. Přeskočeno, už v aplikaci: 1.');
  });
});
