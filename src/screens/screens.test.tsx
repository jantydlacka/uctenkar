import type { ReactElement } from 'react';
import { Alert, Image, TextInput } from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import RootLayout from '../app/_layout';
import { makeItem, makeReceipt } from '../core/testReceipt';
import type { Db } from '../data/db';
import { addPhoto, claimNext, createDraft, deleteReceipt, finishDraft, saveFailure, saveTranscript } from '../data/receipts';
import { openTestDb } from '../data/test-db';
import { DetailScreen } from './DetailScreen';
import { SessionContext } from './hooks';
import { MonthScreen } from './MonthScreen';
import { PhotoScreen } from './PhotoScreen';
import { createSession } from './session';
import type { Session } from './session';
import { SettingsScreen } from './SettingsScreen';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() };
const mockOpenSession = jest.fn();
let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => {
  const { createElement, useEffect } = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    Stack: Object.assign(() => createElement(Text, null, 'the app'), { Screen: () => null }),
  };
});
jest.mock('./expo-session', () => ({ openSession: () => mockOpenSession() }));
jest.mock('react-native-safe-area-context', () =>
  jest.requireActual('react-native-safe-area-context/jest/mock').default,
);

declare const global: { IS_REACT_ACT_ENVIRONMENT: boolean };
global.IS_REACT_ACT_ENVIRONMENT = true;

let db: Db;
let session: Session;
const app = {
  wake: jest.fn<Promise<string | null>, []>(),
  takePhoto: jest.fn<Promise<string | null>, [string | null]>(),
  deletePhoto: jest.fn(async () => undefined),
};
const keys = {
  load: jest.fn<Promise<string | null>, []>(),
  save: jest.fn(async () => undefined),
  remove: async () => undefined,
  check: jest.fn<Promise<'ok' | 'invalid' | 'offline'>, []>(),
};

const settle = () =>
  act(async () => {
    for (let i = 0; i < 50; i += 1) await new Promise(setImmediate);
  });

let rendered: ReactTestRenderer;

beforeEach(async () => {
  jest.clearAllMocks();
  db = await openTestDb();
  app.wake.mockResolvedValue(null);
  app.takePhoto.mockResolvedValue(null);
  keys.load.mockResolvedValue('key');
  keys.check.mockResolvedValue('ok');
  mockRouter.canGoBack.mockReturnValue(true);
  session = createSession(
    {
      ...app,
      db,
      photoUri: (name) => `file:///${name}`,
      subscribe: (listener) => {
        listener({ running: false, message: null });
        return () => undefined;
      },
    },
    keys,
  );
  session.start();
});

afterEach(() => act(() => rendered.unmount()));

const show = async (screen: ReactElement) => {
  await act(async () => {
    rendered = create(<SessionContext value={session}>{screen}</SessionContext>);
  });
  await settle();
};

const texts = (): string =>
  rendered.root
    .findAll((node) => (node.type as unknown) === 'Text')
    .map((node) => [node.props.children].flat(3).join(''))
    .join('\n')
    .replace(/ /g, ' ');

const buttons = () => rendered.root.findAll((node) => typeof node.props.onPress === 'function' && typeof node.props.title === 'string');
const button = (title: string) => buttons().find((node) => node.props.title === title);

const press = async (title: string) => {
  const found = button(title);
  if (!found) throw new Error(`No button ${title}`);
  await act(async () => found.props.onPress());
  await settle();
};

const TAKEN = '2026-03-20T12:00:00';

const addDraft = async (id: string, takenAt = TAKEN) => {
  await createDraft(db, id, takenAt);
  await addPhoto(db, id, `${id}.jpg`);
};

const addTranscribed = async (id: string, patch = {}) => {
  await addDraft(id);
  await finishDraft(db, id);
  await claimNext(db, []);
  await saveTranscript(db, id, makeReceipt(patch), {
    findings: [{ check: 'soucet_polozek', text: 'Součet nesedí.', severity: 'error' }],
    skipped: ['platby'],
  });
};

describe('root', () => {
  const root = async () => {
    await act(async () => {
      rendered = create(<RootLayout />);
    });
    await settle();
  };

  it('says that the database cannot be opened and tries again', async () => {
    mockOpenSession.mockRejectedValueOnce(new Error('SQLITE_CANTOPEN'));
    await root();
    expect(texts()).toContain('Data v telefonu se nepodařilo otevřít.');
    mockOpenSession.mockResolvedValueOnce(session);
    await press('Zkusit znovu');
    expect(texts()).toBe('the app');
  });
});

describe('month', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-04-10T12:00:00'),
      doNotFake: ['setImmediate', 'setTimeout', 'clearTimeout', 'nextTick', 'queueMicrotask'],
    });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('of an empty app', async () => {
    await show(<MonthScreen />);
    expect(texts()).toContain('0,00 Kč');
    expect(texts()).toContain('V tomto měsíci není žádná účtenka.');
    expect(button('Vyfotit')).toBeDefined();
    expect(button('Vložit API klíč')).toBeUndefined();
  });

  it('shows purchases with their status and categories', async () => {
    await addTranscribed('a');
    await show(<MonthScreen />);
    const back = rendered.root.findByProps({ label: 'Předchozí měsíc' });
    await act(async () => back.props.onShow(back.props.month));
    await settle();
    expect(texts()).toContain('Březen 2026');
    expect(texts()).toContain('Sample Shop');
    expect(texts()).toContain('Ke kontrole');
    expect(texts()).toContain('1 ke kontrole');
    expect(texts()).toContain('Pečivo');
    await press('Vyfotit');
    expect(texts()).toContain('Duben 2026');
  });

  it('has no working button while the camera is open', async () => {
    await addDraft('a');
    app.takePhoto.mockReturnValue(new Promise(() => undefined));
    await show(<MonthScreen />);
    await press('Vyfotit');
    expect(buttons().map(({ props }) => [props.title, props.disabled])).toEqual([
      ['Hotovo', true],
      ['Pokračovat (další část)', true],
      ['Smazat', true],
      ['Vyfotit', true],
    ]);
  });

  it('asks for the key', async () => {
    keys.load.mockResolvedValue(null);
    session.start();
    await show(<MonthScreen />);
    await press('Vložit API klíč');
    expect(mockRouter.push).toHaveBeenCalledWith('/settings');
  });

  it('keeps drafts in sight and sends a finished one', async () => {
    await addDraft('a');
    await show(<MonthScreen />);
    expect(texts()).toContain('Rozfocená účtenka, 20. 3. 2026 · 1 fotka');
    await press('Pokračovat (další část)');
    expect(app.takePhoto).toHaveBeenCalledWith('a');
    app.wake.mockClear();
    await press('Hotovo');
    expect(texts()).not.toContain('Rozfocená účtenka');
    expect(app.wake).toHaveBeenCalledTimes(1);
    expect(texts()).toContain('1 účtenka čeká na odeslání');
    await press('Odeslat teď');
    expect(app.wake).toHaveBeenCalledTimes(2);
  });

  it('after a photo offers to finish or to go on', async () => {
    app.takePhoto.mockImplementation(async () => {
      await addDraft('new');
      return 'new';
    });
    await show(<MonthScreen />);
    await press('Vyfotit');
    expect(button('Vyfotit')).toBeUndefined();
    await press('Hotovo');
    expect(button('Vyfotit')).toBeDefined();
  });

  it('says why a photo was not taken, also when shown again', async () => {
    app.takePhoto.mockRejectedValue(Object.assign(new Error(), { code: 'ERR_USER_REJECTED_PERMISSIONS' }));
    await show(<MonthScreen />);
    await press('Vyfotit');
    act(() => rendered.unmount());
    await show(<MonthScreen />);
    expect(texts()).toContain('Povolte fotoaparát v nastavení telefonu.');
    await press('Zavřít');
    expect(texts()).not.toContain('Povolte');
  });

  it('that cannot be loaded says so, with the other messages, and can be loaded again', async () => {
    app.wake.mockRejectedValueOnce(new Error('x'));
    await session.wake();
    const all = jest.spyOn(db, 'all').mockRejectedValueOnce(new Error('x'));
    await show(<MonthScreen />);
    expect(texts()).toContain('Přehled se nepodařilo načíst.');
    expect(texts()).toContain('Data v telefonu nejde načíst.');
    all.mockRestore();
    await press('Zkusit znovu');
    expect(texts()).toContain('0,00 Kč');
  });
});

describe('detail', () => {
  const open = async (id: string) => {
    mockParams = { id };
    await show(<DetailScreen />);
  };

  it('shows the whole receipt', async () => {
    await addTranscribed('a', { polozky: [makeItem({ cena: '40.00', slevy: [{ nazev: null, castka: '-10.00' }] })] });
    await open('a');
    for (const text of [
      'Sample Shop',
      '14. 3. 2026, 10:42',
      '30,00 Kč',
      'Ke kontrole',
      'Součet nesedí.',
      'Nekontrolováno: zaplacená částka.',
      'SAMPLE BREAD 500G',
      'před slevou 40,00 Kč · sleva −10,00 Kč',
      'DPH 12 %',
    ]) {
      expect(texts()).toContain(text);
    }
    expect(rendered.root.findByType(Image).props.source).toEqual({ uri: 'file:///a.jpg' });
    await press('Je to v pořádku');
    expect(texts()).toContain('Přepsaná');
    expect(button('Je to v pořádku')).toBeUndefined();
  });

  it('of a waiting receipt says why the last attempt failed', async () => {
    await addDraft('a');
    await finishDraft(db, 'a');
    await claimNext(db, []);
    await saveFailure(db, 'a', 'Spojení se přerušilo.', 'retry');
    await open('a');
    expect(texts()).toContain('Čeká na odeslání');
    expect(texts()).toContain('Spojení se přerušilo.');
  });

  it('of a duplicate leads to the original', async () => {
    await addTranscribed('a');
    await addTranscribed('b');
    await open('b');
    await press('Sample Shop, 14. 3. 2026'.replace(/\. /g, '. '));
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/receipt/[id]', params: { id: 'a' } });
    await press('Není duplicita');
    expect(button('Není duplicita')).toBeUndefined();
  });

  it('deletes only after a confirmation, then goes back once', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await addTranscribed('a');
    await open('a');
    await press('Smazat');
    expect(mockRouter.back).not.toHaveBeenCalled();
    const confirm = alert.mock.calls[0][2]?.find(({ text }) => text === 'Smazat');
    await act(async () => confirm?.onPress?.());
    await settle();
    expect(app.deletePhoto).toHaveBeenCalledWith('a.jpg');
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });

  it('of a receipt that disappears goes back, or home when there is nowhere to go', async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await addTranscribed('a');
    await open('a');
    await deleteReceipt(db, 'a');
    await act(() => session.wake());
    await settle();
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
  });
});

describe('photo', () => {
  it('says when it cannot be shown', async () => {
    mockParams = { file: 'a.jpg' };
    await show(<PhotoScreen />);
    act(() => rendered.root.findByType(Image).props.onError());
    expect(texts()).toContain('Fotku nejde zobrazit.');
  });
});

describe('settings', () => {
  const type = async (text: string) => {
    await act(async () => rendered.root.findByType(TextInput).props.onChangeText(text));
  };
  const typed = () => rendered.root.findByType(TextInput).props.value;

  it('saves a working key and does not show it any more', async () => {
    await show(<SettingsScreen />);
    expect(rendered.root.findByType(TextInput).props.secureTextEntry).toBe(true);
    await type('sk-test');
    await press('Ověřit a uložit');
    expect(keys.save).toHaveBeenCalledWith('sk-test');
    expect(typed()).toBe('');
    expect(texts()).toContain('Klíč funguje a uložil se.');
    expect(JSON.stringify(rendered.toJSON())).not.toContain('sk-test');
  });

  it('does not save an invalid key', async () => {
    keys.check.mockResolvedValue('invalid');
    await show(<SettingsScreen />);
    await type('sk-test');
    await press('Ověřit a uložit');
    expect(texts()).toContain('Klíč neplatí');
    expect(button('Uložit i bez ověření')).toBeUndefined();
    expect(typed()).toBe('sk-test');
    expect(keys.save).not.toHaveBeenCalled();
  });

  it('lets the user save a key that could not be verified, unless it is changed', async () => {
    keys.check.mockResolvedValue('offline');
    await show(<SettingsScreen />);
    await type('sk-test');
    await press('Ověřit a uložit');
    await type('sk-test2');
    expect(button('Uložit i bez ověření')).toBeUndefined();
    await press('Ověřit a uložit');
    await press('Uložit i bez ověření');
    expect(keys.save).toHaveBeenCalledWith('sk-test2');
  });

  it('forgets how the last attempt ended when left', async () => {
    keys.check.mockResolvedValue('invalid');
    await show(<SettingsScreen />);
    await type('sk-test');
    await press('Ověřit a uložit');
    act(() => rendered.unmount());
    await show(<SettingsScreen />);
    expect(texts()).not.toContain('Klíč neplatí');
  });

  it('has no buttons for what does not exist yet', async () => {
    await show(<SettingsScreen />);
    expect(buttons().map((node) => node.props.title)).toEqual(['Ověřit a uložit', 'Smazat klíč']);
  });
});
