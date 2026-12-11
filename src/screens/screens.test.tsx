import type { ReactElement } from 'react';
import { Alert, Image, TextInput } from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

import NotFound from '../app/+not-found';
import RootLayout from '../app/_layout';
import { makeItem, makeReceipt } from '../core/testReceipt';
import type { Db, SqlValue } from '../data/db';
import { addPhoto, claimNext, createDraft, deleteReceipt, finishDraft, saveFailure, saveTranscript } from '../data/receipts';
import { NewerDataError } from '../data/schema';
import { openTestDb } from '../data/test-db';
import type { Photographed } from '../queue/camera';
import type { WakeReport } from '../queue/wake';
import { makePlan } from '../transfer/testBackup';
import type { Progress } from '../transfer/transfer';
import { DetailScreen } from './DetailScreen';
import { ErrorBoundary } from './ErrorBoundary';
import { SessionContext } from './hooks';
import { MonthScreen } from './MonthScreen';
import { PhotoScreen } from './PhotoScreen';
import { createSession } from './session';
import type { ChosenBackup, Session } from './session';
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
    Redirect: ({ href }: { href: string }) => createElement(Text, null, `redirect to ${href}`),
  };
});
jest.mock('./expo-session', () => ({ openSession: () => mockOpenSession() }));
jest.mock('react-native-safe-area-context', () =>
  jest.requireActual('react-native-safe-area-context/jest/mock').default,
);

// The first render loads and instruments much of React Native; under a cold, parallel coverage run that alone
// took over the default 5 s, and the test left running then broke the ones after it.
jest.setTimeout(60_000);

declare const global: { IS_REACT_ACT_ENVIRONMENT: boolean };
global.IS_REACT_ACT_ENVIRONMENT = true;

let db: Db;
let session: Session;
const app = {
  wake: jest.fn<Promise<WakeReport>, []>(),
  takePhoto: jest.fn<Promise<Photographed | null>, [string | null]>(),
  deletePhoto: jest.fn(async () => undefined),
};
const backups = {
  exportBackup: jest.fn<Promise<number>, [Progress]>(),
  chooseBackup: jest.fn<Promise<ChosenBackup | null>, [Progress]>(),
};
const keys = {
  load: jest.fn<Promise<string | null>, []>(),
  save: jest.fn(async () => undefined),
  remove: jest.fn(async () => undefined),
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
  app.wake.mockResolvedValue({ message: null, unsaved: null });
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
    backups,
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

const alertButton = (alert: jest.SpyInstance, text: string) =>
  (alert.mock.calls.at(-1)?.[2] as { text: string; onPress?: () => void }[] | undefined)?.find(
    (choice) => choice.text === text,
  );

const choose = async (alert: jest.SpyInstance, text: string) => {
  await act(async () => alertButton(alert, text)?.onPress?.());
  await settle();
};

/** From now on, loading data hangs or fails once; changes still work. */
const breakLoading = (how: 'hang' | 'failOnce') => {
  const all = db.all;
  let failed = false;
  return jest.spyOn(db, 'all').mockImplementation(((sql: string, params?: SqlValue[]) => {
    if (sql.includes('RETURNING')) return all(sql, params);
    if (how === 'hang') return new Promise(() => undefined);
    if (failed) return all(sql, params);
    failed = true;
    return Promise.reject(new Error('x'));
  }) as Db['all']);
};

const titles = () => buttons().map(({ props }) => [props.title, props.disabled]);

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

  it('says that the data are from a newer version', async () => {
    mockOpenSession.mockRejectedValueOnce(new NewerDataError());
    await root();
    expect(texts()).toContain('Data jsou z novější verze aplikace. Aktualizujte aplikaci.');
  });

  it('says in Czech that something went wrong and tries again', async () => {
    const retry = jest.fn(async () => undefined);
    await show(<ErrorBoundary error={new Error('x')} retry={retry} />);
    expect(texts()).toContain('V aplikaci se něco pokazilo.');
    await press('Zkusit znovu');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('sends an unknown address home', async () => {
    await show(<NotFound />);
    expect(texts()).toBe('redirect to /');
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

  it('goes to the next month and opens a receipt', async () => {
    await addTranscribed('a');
    await show(<MonthScreen />);
    const back = rendered.root.findByProps({ label: 'Předchozí měsíc' });
    await act(async () => back.props.onShow(back.props.month));
    await settle();
    const row = rendered.root.find((node) => node.props.accessibilityRole === 'button' && node.props.android_ripple);
    await act(async () => row.props.onPress());
    expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/receipt/[id]', params: { id: 'a' } });
    const [next] = rendered.root.findAll(
      (node) => node.props.accessibilityLabel === 'Další měsíc' && typeof node.props.onPress === 'function',
    );
    await act(async () => next.props.onPress());
    await settle();
    expect(texts()).toContain('Duben 2026');
  });

  it('shows discounts on receipts, what is not in a category, and bars by the amount', async () => {
    await addTranscribed('a', {
      datum: '2026-04-05',
      celkem: '25.00',
      k_uhrade: '25.00',
      polozky: [
        makeItem({ cena: '20.00' }),
        makeItem({ nazev: 'SAMPLE MILK', cena: '5.00', kategorie: 'potraviny/mlecne' }),
        makeItem({ nazev: 'SAMPLE ROLL', cena: null }),
      ],
      slevy_dokladu: [{ nazev: null, castka: '-5.00' }],
    });
    await show(<MonthScreen />);
    expect(texts()).toContain('Slevy na doklad\n−5,00 Kč');
    expect(texts()).toContain('Nerozděleno\n5,00 Kč');
    const widths = rendered.root
      .findAll((node) => (node.type as unknown) === 'View' && typeof [node.props.style].flat()[1]?.width === 'string')
      .map((node) => [node.props.style].flat()[1].width);
    expect(widths).toEqual(['100%', '25%']);
  });

  it('shows why a receipt is not transcribed', async () => {
    await addDraft('a', '2026-04-05T10:00:00');
    await finishDraft(db, 'a');
    await claimNext(db, []);
    await saveFailure(db, 'a', 'Spojení se přerušilo.', 'retry');
    await show(<MonthScreen />);
    expect(texts()).toContain('Spojení se přerušilo.');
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

  it('asks for a key that cannot be read', async () => {
    keys.load.mockRejectedValue(new Error('locked'));
    session.start();
    await show(<MonthScreen />);
    expect(texts()).toContain('Uložený API klíč nejde přečíst. Vložte ho prosím znovu.');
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

  it('deletes a draft only after a confirmation', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await addDraft('a');
    await show(<MonthScreen />);
    await press('Smazat');
    expect(texts()).toContain('Rozfocená účtenka');
    await choose(alert, 'Smazat');
    expect(texts()).not.toContain('Rozfocená účtenka');
    alert.mockRestore();
  });

  it('keeps the buttons of the old data waiting until the data after an action are there', async () => {
    await addDraft('a');
    await show(<MonthScreen />);
    const all = breakLoading('hang');
    await press('Hotovo');
    expect(titles()).toContainEqual(['Hotovo', true]);
    all.mockRestore();
    await act(() => session.wake());
    await settle();
    expect(button('Hotovo')).toBeUndefined();
    expect(texts()).not.toContain('S účtenkou to teď nejde udělat.');
  });

  it('that cannot be loaded again keeps what it has, with the message and a way to try again', async () => {
    await addDraft('a');
    await show(<MonthScreen />);
    breakLoading('failOnce');
    await press('Hotovo');
    expect(texts()).toContain('Přehled se nepodařilo načíst.');
    expect(texts()).toContain('Rozfocená účtenka');
    expect(titles()).toContainEqual(['Vyfotit', false]);
    expect(titles()).toContainEqual(['Hotovo', false]);
    await press('Zkusit znovu');
    expect(texts()).not.toContain('Přehled se nepodařilo načíst.');
    expect(texts()).not.toContain('Rozfocená účtenka');
  });

  it('after a photo offers to finish or to go on, without a card of the same draft', async () => {
    app.takePhoto.mockImplementation(async () => {
      await addDraft('new');
      return { draftId: 'new', rescued: false };
    });
    await show(<MonthScreen />);
    await press('Vyfotit');
    expect(texts()).toContain('Vyfoceno: 1 fotka. Je na ní celá účtenka?');
    expect(texts()).not.toContain('Rozfocená účtenka');
    expect(titles()).toEqual([
      ['Hotovo', false],
      ['Pokračovat (další část)', false],
      ['Smazat', false],
    ]);
    await addPhoto(db, 'new', 'new-2.jpg');
    await act(() => session.wake());
    app.takePhoto.mockReturnValueOnce(new Promise(() => undefined));
    await press('Pokračovat (další část)');
    expect(app.takePhoto).toHaveBeenLastCalledWith('new');
    expect(texts()).toContain('Vyfoceno: 2 fotky. Je na nich celá účtenka?');
    expect(titles()).toEqual([
      ['Hotovo', true],
      ['Pokračovat (další část)', true],
      ['Smazat', true],
    ]);
  });

  it('finishes the draft in the bottom bar', async () => {
    app.takePhoto.mockImplementation(async () => {
      await addDraft('new');
      return { draftId: 'new', rescued: false };
    });
    await show(<MonthScreen />);
    await press('Vyfotit');
    await press('Hotovo');
    expect(button('Vyfotit')).toBeDefined();
    expect(texts()).toContain('1 účtenka čeká na odeslání');
  });

  it('after a photo of an earlier launch says so and shows its draft as a card', async () => {
    app.takePhoto.mockImplementation(async () => {
      await addDraft('earlier');
      return { draftId: 'earlier', rescued: true };
    });
    await show(<MonthScreen />);
    await press('Vyfotit');
    expect(texts()).toContain('Našla se dřívější fotka');
    expect(texts()).toContain('Rozfocená účtenka');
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
    expect(texts()).toContain('Hotová');
    expect(button('Je to v pořádku')).toBeUndefined();
  });

  it('keeps the buttons of the old data waiting until the data after an action are there', async () => {
    await addTranscribed('a');
    await open('a');
    const realTx = db.tx;
    const tx = jest
      .spyOn(db, 'tx')
      .mockImplementation(() => new Promise(() => undefined))
      .mockImplementationOnce(realTx);
    await press('Je to v pořádku');
    expect(titles()).toContainEqual(['Zkusit znovu', true]);
    tx.mockRestore();
    await act(() => session.wake());
    await settle();
    expect(titles()).toContainEqual(['Zkusit znovu', false]);
    expect(texts()).toContain('Hotová');
  });

  it('lists VAT under its own heading, apart from discounts', async () => {
    await addTranscribed('a', { slevy_dokladu: [{ nazev: 'Kupon', castka: '-5.00' }] });
    await open('a');
    expect(texts()).toMatch(/Kupon\n−5,00 Kč\nZ toho DPH\nDPH 12 %\n3,21 Kč/);
  });

  it('puts the notes of each item under that item', async () => {
    await addTranscribed('a', {
      polozky: [
        makeItem({ nazev: 'FIRST' }),
        makeItem({ nazev: 'SECOND', cena: '40.00', slevy: [{ nazev: null, castka: '-10.00' }] }),
      ],
    });
    await open('a');
    expect(texts()).toMatch(/FIRST\nPečivo\n30,00 Kč\nSECOND\npřed slevou 40,00 Kč/);
  });

  it('sends a transcribed receipt again only after saying that it is paid again', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await addTranscribed('a');
    await open('a');
    await press('Zkusit znovu');
    expect(alert.mock.calls[0][1]).toContain('znovu zaplatí');
    expect(texts()).toContain('Ke kontrole');
    await choose(alert, 'Odeslat znovu');
    expect(texts()).toContain('Čeká na odeslání');
    expect(app.wake).toHaveBeenCalled();
    alert.mockRestore();
  });

  it('sends a receipt that failed without a transcript again only after saying that it is paid', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await addDraft('a');
    await finishDraft(db, 'a');
    await claimNext(db, []);
    await saveFailure(db, 'a', 'Nejde přečíst.', 'permanent');
    await open('a');
    await press('Zkusit znovu');
    expect(alert.mock.calls[0][1]).toBe(
      'Pokud to půjde, účtenka se odešle k přepisu a odeslání se zaplatí z vašeho účtu.',
    );
    expect(texts()).toContain('Nepřepsaná');
    await choose(alert, 'Odeslat');
    expect(texts()).toContain('Čeká na odeslání');
    alert.mockRestore();
  });

  it('says before deleting a receipt being transcribed that it may be paid', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await addDraft('a');
    await finishDraft(db, 'a');
    await claimNext(db, []);
    await open('a');
    await press('Smazat');
    expect(alert.mock.calls[0][1]).toBe('Účtenka i její fotky se smažou natrvalo. Přepis už možná probíhá a zaplatí se.');
    alert.mockRestore();
  });

  it('has no working button while the camera is open, and shows the messages', async () => {
    app.wake.mockRejectedValueOnce(new Error('x'));
    await session.wake();
    await addTranscribed('a');
    app.takePhoto.mockReturnValue(new Promise(() => undefined));
    void session.takePhoto(null);
    await open('a');
    expect(texts()).toContain('Data v telefonu nejde načíst.');
    expect(titles()).toEqual([
      ['Zavřít', undefined],
      ['Je to v pořádku', true],
      ['Zkusit znovu', true],
      ['Smazat', true],
    ]);
  });

  it('that cannot be loaded again keeps what it has, with the message and a way to try again', async () => {
    await addTranscribed('a');
    await open('a');
    jest.spyOn(db, 'tx').mockRejectedValueOnce(new Error('x'));
    await act(() => session.wake());
    await settle();
    expect(texts()).toContain('Účtenku se nepodařilo načíst.');
    expect(texts()).toContain('Sample Shop');
    await press('Zkusit znovu');
    expect(texts()).not.toContain('Účtenku se nepodařilo načíst.');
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
    await choose(alert, 'Smazat');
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

  it('is decoded for its enlarged size from the start', async () => {
    mockParams = { file: 'a.jpg' };
    await show(<PhotoScreen />);
    const image = () => rendered.root.findByType(Image).props;
    const { width } = image().style;
    expect(image().resizeMultiplier).toBe(2);
    await act(async () => rendered.root.findByProps({ accessibilityLabel: 'Fotka účtenky' }).props.onPress());
    expect(image().style.width).toBe(width * 2);
  });
});

describe('settings', () => {
  const type = async (text: string) => {
    await act(async () => rendered.root.findByType(TextInput).props.onChangeText(text));
  };
  const typed = () => rendered.root.findByType(TextInput).props.value;

  it('saves a working key and does not show it any more', async () => {
    await show(<SettingsScreen />);
    expect(rendered.root.findByType(TextInput).props).toMatchObject({ secureTextEntry: true, autoCorrect: false });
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

  it('deletes the key only after a confirmation', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await show(<SettingsScreen />);
    await press('Smazat klíč');
    expect(keys.remove).not.toHaveBeenCalled();
    await choose(alert, 'Smazat');
    expect(keys.remove).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });

  it('shows the messages', async () => {
    app.wake.mockRejectedValueOnce(new Error('x'));
    await session.wake();
    await show(<SettingsScreen />);
    expect(texts()).toContain('Data v telefonu nejde načíst.');
  });

  it('says what the backup leaves out', async () => {
    await show(<SettingsScreen />);
    expect(texts()).toContain('Záloha obsahuje účtenky a jejich fotky. Rozfocené účtenky ani API klíč v ní nejsou.');
  });

  it('has the key, then export and import', async () => {
    await show(<SettingsScreen />);
    expect(buttons().map((node) => node.props.title)).toEqual(['Ověřit a uložit', 'Smazat klíč', 'Exportovat', 'Importovat']);
  });

  it('disables export and import while one runs and shows its progress', async () => {
    let finish: (receipts: number) => void = () => undefined;
    backups.exportBackup.mockImplementation((onProgress) => {
      onProgress(1, 2);
      return new Promise((resolve) => (finish = resolve));
    });
    await show(<SettingsScreen />);
    await press('Exportovat');
    expect(button('Exportovat')?.props.disabled).toBe(true);
    expect(button('Importovat')?.props.disabled).toBe(true);
    expect(texts()).toContain('Připravuji zálohu… 50 %');
    await act(async () => finish(4));
    await settle();
    expect(button('Importovat')?.props.disabled).toBe(false);
    expect(texts()).toContain('Záloha je připravená. Účtenek v ní: 4.');
  });

  it('imports only after the user saw what will happen', async () => {
    const importIt = jest.fn(async () => ({ added: 2, skipped: 1, paid: 1 }));
    const plan = makePlan({ fresh: 2, paid: 1, skipped: 1 });
    backups.chooseBackup.mockResolvedValue({ plan, importIt, discard: jest.fn() });
    await show(<SettingsScreen />);
    await press('Importovat');
    expect(texts()).toContain(
      'Účtenek v záloze: 3. Nových: 2. Už v aplikaci, zůstanou beze změny: 1. ' +
        'Bez přepisu: 1, pošlou se k přepisu a každý přepis se platí z vašeho účtu.',
    );
    expect(button('Exportovat')?.props.disabled).toBe(true);
    expect(importIt).not.toHaveBeenCalled();
    await press('Importovat zálohu');
    expect(importIt).toHaveBeenCalledTimes(1);
    expect(texts()).toContain('Import je hotový. Přidáno: 2.');
    expect(button('Importovat zálohu')).toBeUndefined();
  });

  it('lets the user cancel the import', async () => {
    const discard = jest.fn();
    const plan = makePlan({ fresh: 1 });
    backups.chooseBackup.mockResolvedValue({ plan, importIt: jest.fn(), discard });
    await show(<SettingsScreen />);
    await press('Importovat');
    expect(texts()).not.toContain('Bez přepisu');
    await press('Zrušit');
    expect(discard).toHaveBeenCalledTimes(1);
    expect(button('Importovat zálohu')).toBeUndefined();
  });
});
