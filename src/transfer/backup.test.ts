import { makeItem, makeReceipt, TODAY } from '../core/testReceipt';
import type { Transcript } from '../core/transcript';
import { BackupError, checkEntries, importedStatus, LIMITS, parseBackup, planImport } from './backup';
import type { Backup, BackupReceipt } from './backup';

const receipt = (patch: Partial<BackupReceipt> = {}): BackupReceipt => ({
  id: 'r1',
  takenAt: '2026-03-14T10:45:00',
  confirmed: false,
  notDuplicate: false,
  transcript: makeReceipt(),
  categories: ['potraviny/pecivo'],
  photos: ['r1.jpg'],
  ...patch,
});

const backup = (patch: Partial<Backup> = {}): Backup => ({
  format: 1,
  receipts: [receipt()],
  categoryMap: [{ name: 'SAMPLE BREAD 500G', category: 'potraviny/pecivo' }],
  ...patch,
});

const parse = (value: unknown) => parseBackup(JSON.stringify(value));

const NOT_BACKUP = 'Soubor není záloha Útratníku nebo je poškozený.';

describe('parseBackup', () => {
  it('takes a backup as it was written', () => {
    expect(parse(backup())).toEqual(backup());
  });

  it('takes a receipt without a transcript', () => {
    const empty = backup({ receipts: [receipt({ transcript: null, categories: [] })] });
    expect(parse(empty)).toEqual(empty);
  });

  it('keeps what the transcript could not take over and unknown categories', () => {
    const transcript = makeReceipt({
      necitelne_udaje: ['Položka 1: chybí typ, bráno jako zboží.'],
      polozky: [makeItem({ kategorie: 'ostatni', kategorie_neznama: 'kosmetika' })],
    });
    const kept = backup({ receipts: [receipt({ transcript, categories: ['ostatni'] })] });
    expect(parse(kept).receipts[0].transcript).toEqual(transcript);
  });

  it('says that a newer app wrote it', () => {
    expect(() => parse({ ...backup(), format: 2 })).toThrow('Záloha je z novější verze aplikace. Aktualizujte aplikaci.');
  });

  const broken: [string, unknown][] = [
    ['text that is not JSON', '{'],
    ['no format', { receipts: [], categoryMap: [] }],
    ['format 0', { ...backup(), format: 0 }],
    ['format as text', { ...backup(), format: '1' }],
    ['a list', [backup()]],
    ['no receipts', { format: 1, categoryMap: [] }],
    ['no category map', { format: 1, receipts: [] }],
    ['an id with a slash', backup({ receipts: [receipt({ id: 'a/b' })] })],
    ['an empty id', backup({ receipts: [receipt({ id: '' })] })],
    ['an id twice', backup({ receipts: [receipt(), receipt({ photos: ['other.jpg'] })] })],
    ['a time with a zone', backup({ receipts: [receipt({ takenAt: '2026-03-14T10:45:00Z' })] })],
    ['a photo used twice', backup({ receipts: [receipt(), receipt({ id: 'r2' })] })],
    ['no photo', backup({ receipts: [receipt({ photos: [] })] })],
    ['a photo name with ../', backup({ receipts: [receipt({ photos: ['../r1.jpg'] })] })],
    ['a photo that is not a JPEG by name', backup({ receipts: [receipt({ photos: ['r1.png'] })] })],
    ['a category per item missing', backup({ receipts: [receipt({ categories: [] })] })],
    ['an unknown category of an item', backup({ receipts: [receipt({ categories: ['kosmetika'] })] })],
    ['an unknown category in the map', backup({ categoryMap: [{ name: 'X', category: 'kosmetika' }] })],
    ['a map with an object', backup({ categoryMap: { X: 'ostatni' } as unknown as Backup['categoryMap'] })],
    ['confirmed as text', backup({ receipts: [receipt({ confirmed: 'yes' as unknown as boolean })] })],
  ];
  it.each(broken)('refuses %s', (_, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    expect(() => parseBackup(text)).toThrow(NOT_BACKUP);
    expect(() => parseBackup(text)).toThrow(BackupError);
  });

  const brokenTranscripts: [string, (t: Record<string, unknown>) => void][] = [
    ['an amount as a number', (t) => (t.celkem = 30)],
    ['a missing field', (t) => delete t.k_uhrade],
    ['no items', (t) => delete t.polozky],
    ['a shop as text', (t) => (t.obchod = 'Shop')],
    ['an unknown item type', (t) => ((t.polozky as Record<string, unknown>[])[0].typ = 'dar')],
    ['an item number twice', (t) => (t.polozky = [makeItem(), makeItem()])],
    ['an unknown category', (t) => ((t.polozky as Record<string, unknown>[])[0].kategorie = 'kosmetika')],
    ['a VAT rate as text', (t) => ((t.polozky as Record<string, unknown>[])[0].dph_sazba = '12')],
    ['a payer flag as text', (t) => (t.platce_dph = 'ano')],
    ['a recap as an object', (t) => (t.dph_rekapitulace = {})],
    ['unreadable details as text', (t) => (t.necitelne_udaje = 'x')],
  ];
  it.each(brokenTranscripts)('refuses a transcript with %s', (_, damage) => {
    const transcript = JSON.parse(JSON.stringify(makeReceipt())) as Record<string, unknown>;
    damage(transcript);
    const categories = Array.isArray(transcript.polozky) ? transcript.polozky.map(() => 'potraviny/pecivo') : [];
    const value = backup({ receipts: [receipt({ transcript: transcript as Transcript, categories })] });
    expect(() => parse(value)).toThrow(NOT_BACKUP);
  });

  it('keeps fields of the archive the app does not know', () => {
    const transcript = { ...makeReceipt(), extra: 'kept' };
    expect(parse(backup({ receipts: [receipt({ transcript })] })).receipts[0].transcript).toEqual(transcript);
  });
});

describe('checkEntries', () => {
  const entry = (name: string, size = 100) => ({ name, size });

  it('splits data.json from the photos', () => {
    const { data, photos } = checkEntries([entry('data.json'), entry('photos/a.jpg'), entry('photos/B-1.JPEG')]);
    expect(data.name).toBe('data.json');
    expect([...photos.keys()]).toEqual(['a.jpg', 'B-1.JPEG']);
  });

  it.each([
    'photos/../a.jpg',
    '../photos/a.jpg',
    'photos/../../a.jpg',
    '/photos/a.jpg',
    'photos/sub/a.jpg',
    'photos\\a.jpg',
    'photos/a\\b.jpg',
    'photos/C:a.jpg',
    'C:/photos/a.jpg',
    'photos/a\u0000.jpg',
    'photos/..jpg',
    'photos/.jpg',
    'photos/',
    'photos/a.png',
    'photos/a.jpg.exe',
    'other.txt',
    'Data.json',
  ])('refuses the entry %j', (name) => {
    expect(() => checkEntries([entry('data.json'), entry(name)])).toThrow(NOT_BACKUP);
  });

  it('refuses a zip without data.json', () => {
    expect(() => checkEntries([entry('photos/a.jpg')])).toThrow(NOT_BACKUP);
  });

  it('refuses a photo over the limit by its declared size', () => {
    expect(() => checkEntries([entry('data.json'), entry('photos/a.jpg', LIMITS.photo + 1)])).toThrow(
      'Záloha je příliš velká.',
    );
  });

  it('refuses data.json over the limit by its declared size', () => {
    expect(() => checkEntries([entry('data.json', LIMITS.data + 1)])).toThrow('Záloha je příliš velká.');
  });

  it('refuses more in total than the limit, by declared sizes', () => {
    const photos = Array.from({ length: Math.ceil(LIMITS.total / LIMITS.photo) + 1 }, (_, n) =>
      entry(`photos/${n}.jpg`, LIMITS.photo),
    );
    expect(() => checkEntries([entry('data.json'), ...photos])).toThrow('Záloha je příliš velká.');
  });
});

describe('planImport', () => {
  const three = backup({
    receipts: [
      receipt({ id: 'a', photos: ['a.jpg'] }),
      receipt({ id: 'b', photos: ['b.jpg'], transcript: null, categories: [] }),
      receipt({ id: 'c', photos: ['c.jpg'], transcript: null, categories: [] }),
    ],
  });

  it('adds what is new and counts the paid sends', () => {
    const plan = planImport(three, new Set());
    expect(plan).toMatchObject({ receipts: 3, skipped: 0, paid: 2 });
    expect(plan.added.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  });

  it('leaves receipts the app already has', () => {
    const plan = planImport(three, new Set(['a', 'b']));
    expect(plan).toMatchObject({ receipts: 3, skipped: 2, paid: 1 });
    expect(plan.added.map(({ id }) => id)).toEqual(['c']);
  });
});

describe('importedStatus', () => {
  it('validates again with the given day', () => {
    const tomorrow = receipt({ transcript: makeReceipt({ datum: '2026-12-12' }) });
    expect(importedStatus(tomorrow, TODAY).status).toBe('review');
    expect(importedStatus(tomorrow, '2026-12-12').status).toBe('done');
  });

  it('makes a receipt without a transcript wait to be sent', () => {
    expect(importedStatus(receipt({ transcript: null, categories: [] }), TODAY)).toEqual({
      status: 'pending',
      validation: null,
    });
  });

  it('turns details that could not be taken over into findings', () => {
    const unread = receipt({ transcript: makeReceipt({ necitelne_udaje: ['Obchod: očekáván objekt.'] }) });
    const { status, validation } = importedStatus(unread, TODAY);
    expect(status).toBe('review');
    expect(validation?.findings.map(({ check }) => check)).toContain('necitelny_udaj');
  });

  it('keeps an unknown category for review', () => {
    const transcript = makeReceipt({ polozky: [makeItem({ kategorie: 'ostatni', kategorie_neznama: 'kosmetika' })] });
    expect(importedStatus(receipt({ transcript, categories: ['ostatni'] }), TODAY).status).toBe('review');
  });

  it('keeps a review the user confirmed', () => {
    const wrongTotal = makeReceipt({ celkem: '31.00' });
    expect(importedStatus(receipt({ transcript: wrongTotal }), TODAY).status).toBe('review');
    expect(importedStatus(receipt({ transcript: wrongTotal, confirmed: true }), TODAY).status).toBe('done');
  });
});
