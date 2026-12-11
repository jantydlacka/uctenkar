import { confirmReview, deleteReceipt, finishDraft, notDuplicate, requestRetry } from '../data/receipts';
import type { openApp } from '../queue/app';
import { BackupError } from '../transfer/backup';
import type { ImportPlan } from '../transfer/backup';
import type { ImportResult, Progress } from '../transfer/transfer';
import { errorText } from './errorText';
import { NO_MESSAGES } from './messages';
import type { Messages, MessageSource } from './messages';

type App = Awaited<ReturnType<typeof openApp>>;

export type Keys = {
  load: () => Promise<string | null>;
  save: (key: string) => Promise<void>;
  remove: () => Promise<void>;
  /** Never throws. */
  check: (key: string) => Promise<'ok' | 'invalid' | 'offline'>;
};

/** A file the user chose and that was checked; until imported or discarded it stays open. */
export type ChosenBackup = {
  plan: ImportPlan;
  importIt: (onProgress: Progress) => Promise<ImportResult>;
  discard: () => void;
};

export type Backups = {
  /** Writes a backup and offers it to be shared or saved; returns the number of receipts in it. */
  exportBackup: (onProgress: Progress) => Promise<number>;
  /** Null when the user chose no file. */
  chooseBackup: (onProgress: Progress) => Promise<ChosenBackup | null>;
};

export type KeyResult =
  | 'checking'
  | 'invalid'
  | 'unverified'
  | 'saved'
  | 'savedUnverified'
  | 'notSaved'
  | 'removed'
  | 'notRemoved';

export type SessionState = {
  /** Whether the queue is sending receipts. */
  running: boolean;
  messages: Messages;
  /** An action of the user is being carried out. */
  busy: boolean;
  photographing: boolean;
  /** The draft which got the last photo. */
  photographedDraftId: string | null;
  key: 'unknown' | 'saved' | 'missing' | 'unreadable';
  /** How the last change of the key ended. */
  keyResult: KeyResult | null;
  /** Grows whenever the data may have changed. */
  revision: number;
  /** The revision after the last action; until it is shown, the buttons show what was before. */
  actionRevision: number;
  /** `text` is the progress while busy, then the result; `plan` waits for the user to confirm. */
  transfer: { busy: boolean; text: string | null; plan: ImportPlan | null };
};

export type Session = ReturnType<typeof createSession>;

const WAKE_FAILED = 'Data v telefonu nejde načíst. Účtenky se teď neodesílají.';
const PHOTO_FAILED = 'Fotku se nepodařilo uložit. Zkuste to prosím znovu.';
const ACTION_FAILED = 'Nepodařilo se to. Zkuste to prosím znovu.';
const RESCUED =
  'Našla se dřívější fotka, která se nestihla uložit. Je teď u rozfocené účtenky, zkontrolujte ji. ' +
  'Fotoaparát se proto neotevřel, vyfoťte prosím znovu.';

const EXPORT_FAILED = 'Zálohu se nepodařilo vytvořit.';
const IMPORT_FAILED = 'Import se nepodařil. Data v aplikaci zůstala beze změny.';
// The picker copies the file before it returns.
const LOADING = 'Načítám soubor…';
const NOTHING_NEW = 'Všechny účtenky ze zálohy už v aplikaci jsou. Nic se nepřidalo.';

const progressText = (doing: string, done: number, total: number): string =>
  total > 0 ? `${doing}… ${Math.floor((done * 100) / total)} %` : `${doing}…`;

const importedText = ({ added, skipped, paid }: ImportResult): string =>
  [
    `Import je hotový. Přidáno: ${added}.`,
    `Přeskočeno, už v aplikaci: ${skipped}.`,
    ...(paid > 0 ? [`Pošle se k placenému přepisu: ${paid}.`] : []),
  ].join(' ');

const transferError = (error: unknown, fallback: string): string =>
  error instanceof BackupError ? error.message : fallback;

/** How long the camera may stay silent after the return to the app. */
const CAMERA_PATIENCE_MS = 5000;

/** Outlives every screen, so that nothing it has to say gets lost with one. */
export const createSession = (app: App, keys: Keys, backups: Backups) => {
  const { db, photoUri } = app;
  let state: SessionState = {
    running: false,
    messages: NO_MESSAGES,
    busy: false,
    photographing: false,
    photographedDraftId: null,
    key: 'unknown',
    keyResult: null,
    revision: 0,
    actionRevision: 0,
    transfer: { busy: false, text: null, plan: null },
  };
  let chosen: ChosenBackup | null = null;
  let launch: object | null = null;
  let cameraTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  const update = (patch: Partial<SessionState>): void => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  const dataChanged = () => ({ revision: state.revision + 1 });

  const actionEnded = () => ({ revision: state.revision + 1, actionRevision: state.revision + 1 });

  const withMessage = (source: MessageSource, text: string | null) => ({
    messages: { ...state.messages, [source]: text },
  });

  const dismiss = (source: MessageSource): void => update(withMessage(source, null));

  const wake = async (): Promise<void> => {
    try {
      const { message, unsaved } = await app.wake();
      if (message !== null) update(withMessage('rescue', message));
      update({ messages: { ...state.messages, unsaved, wake: null }, ...dataChanged() });
    } catch (error) {
      update({ ...withMessage('wake', errorText(error, WAKE_FAILED)), ...dataChanged() });
    }
  };

  const isOccupied = () => state.busy || state.photographing;

  const perform = async (action: () => Promise<void>): Promise<void> => {
    if (isOccupied()) return;
    update({ busy: true, ...withMessage('action', null) });
    try {
      await action();
    } catch (error) {
      update(withMessage('action', errorText(error, ACTION_FAILED)));
    }
    update({ busy: false, ...actionEnded() });
  };

  /** `draftId` is null for a new receipt. */
  const takePhoto = async (draftId: string | null): Promise<void> => {
    if (isOccupied()) return;
    const mine = {};
    launch = mine;
    update({ photographing: true, ...withMessage('camera', null) });
    try {
      const photographed = await app.takePhoto(draftId);
      update(withMessage('unsaved', null));
      if (photographed?.rescued) update({ photographedDraftId: null, ...withMessage('camera', RESCUED) });
      else if (photographed) update({ photographedDraftId: photographed.draftId });
    } catch (error) {
      update(withMessage('camera', errorText(error, PHOTO_FAILED)));
    }
    if (launch === mine) {
      clearTimeout(cameraTimer);
      update({ photographing: false });
    }
    update(actionEnded());
  };

  /** Android may lose the answer of the camera; only opening it again then saves the photo or explains. */
  const stopWaitingForCamera = (): void => {
    launch = null;
    update({ photographing: false });
  };

  const onAppState = (appState: string): void => {
    clearTimeout(cameraTimer);
    if (appState !== 'active') return;
    if (state.photographing) cameraTimer = setTimeout(stopWaitingForCamera, CAMERA_PATIENCE_MS);
    void wake();
  };

  const readKey = async (): Promise<void> => {
    try {
      update({ key: (await keys.load()) ? 'saved' : 'missing' });
    } catch {
      update({ key: 'unreadable' });
    }
  };

  const storeKey = async (key: string, saved: KeyResult): Promise<boolean> => {
    try {
      await keys.save(key);
    } catch {
      update({ keyResult: 'notSaved' });
      return false;
    }
    update({ key: 'saved', keyResult: saved });
    void wake();
    return true;
  };

  /** Returns whether the key was saved. */
  const submitKey = async (text: string): Promise<boolean> => {
    const key = text.trim();
    if (key === '' || state.keyResult === 'checking') return false;
    update({ keyResult: 'checking' });
    const result = await keys.check(key);
    if (result === 'ok') return storeKey(key, 'saved');
    update({ keyResult: result === 'invalid' ? 'invalid' : 'unverified' });
    return false;
  };

  /** Returns whether the key was saved. */
  const saveUnverifiedKey = async (text: string): Promise<boolean> =>
    state.keyResult === 'unverified' && storeKey(text.trim(), 'savedUnverified');

  const removeKey = async (): Promise<void> => {
    try {
      await keys.remove();
      update({ key: 'missing', keyResult: 'removed' });
    } catch {
      update({ keyResult: 'notRemoved' });
    }
  };

  const forgetKeyResult = (): void => {
    if (state.keyResult !== null && state.keyResult !== 'checking') update({ keyResult: null });
  };

  const setTransfer = (transfer: Partial<SessionState['transfer']>): void =>
    update({ transfer: { ...state.transfer, ...transfer } });

  const isTransferring = () => state.transfer.busy || chosen !== null;

  const showing = (doing: string): Progress => (done, total) => setTransfer({ text: progressText(doing, done, total) });

  const exportBackup = async (): Promise<void> => {
    if (isTransferring()) return;
    setTransfer({ busy: true, text: progressText('Připravuji zálohu', 0, 0) });
    try {
      const receipts = await backups.exportBackup(showing('Připravuji zálohu'));
      setTransfer({ busy: false, text: `Záloha je připravená. Účtenek v ní: ${receipts}.` });
    } catch (error) {
      setTransfer({ busy: false, text: transferError(error, EXPORT_FAILED) });
    }
  };

  /** Checks the chosen file and asks to confirm its plan; with nothing new it does not ask. */
  const chooseBackup = async (): Promise<void> => {
    if (isTransferring()) return;
    setTransfer({ busy: true, text: LOADING });
    try {
      const backup = await backups.chooseBackup(showing('Kontroluji zálohu'));
      if (backup === null) {
        setTransfer({ busy: false, text: null });
        return;
      }
      if (backup.plan.added.length === 0) {
        backup.discard();
        setTransfer({ busy: false, text: NOTHING_NEW });
        return;
      }
      chosen = backup;
      setTransfer({ busy: false, text: null, plan: backup.plan });
    } catch (error) {
      setTransfer({ busy: false, text: transferError(error, IMPORT_FAILED) });
    }
  };

  const confirmImport = async (): Promise<void> => {
    const backup = chosen;
    if (backup === null || state.transfer.busy) return;
    setTransfer({ busy: true, plan: null, text: progressText('Importuji', 0, 0) });
    try {
      const result = await backup.importIt(showing('Importuji'));
      setTransfer({ text: importedText(result) });
      update(dataChanged());
      void wake();
    } catch (error) {
      setTransfer({ text: transferError(error, IMPORT_FAILED) });
    }
    chosen = null;
    setTransfer({ busy: false });
  };

  const cancelImport = (): void => {
    if (chosen === null || state.transfer.busy) return;
    chosen.discard();
    chosen = null;
    setTransfer({ plan: null, text: null });
  };

  const start = (): void => {
    app.subscribe(({ running, message }) =>
      update({ running, ...withMessage('queue', message), ...dataChanged() }),
    );
    void readKey();
    void wake();
  };

  return {
    db,
    photoUri,
    start,
    onAppState,
    wake,
    dismiss,
    takePhoto,
    submitKey,
    saveUnverifiedKey,
    removeKey,
    forgetKeyResult,
    exportBackup,
    chooseBackup,
    confirmImport,
    cancelImport,
    getState: () => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    finishDraft: (id: string) =>
      perform(async () => {
        await finishDraft(db, id);
        void wake();
      }),
    retry: (id: string) =>
      perform(async () => {
        await requestRetry(db, id);
        void wake();
      }),
    confirm: (id: string) => perform(() => confirmReview(db, id)),
    notDuplicate: (id: string) => perform(() => notDuplicate(db, id)),
    remove: (id: string) =>
      perform(async () => {
        for (const file of await deleteReceipt(db, id)) await app.deletePhoto(file);
      }),
  };
};
