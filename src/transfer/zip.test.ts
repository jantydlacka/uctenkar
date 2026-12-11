import { strToU8, zipSync } from 'fflate';

import { memorySource, readZipEntries, readZipEntry, ZipError } from './zip';

const LIMIT = 100;

const zipOf = (files: Record<string, Uint8Array>, level: 0 | 6 = 0) => zipSync(files, { level });

const entriesOf = (zip: Uint8Array, limit = LIMIT) => readZipEntries(memorySource(zip), limit);

const contentOf = async (zip: Uint8Array, name: string) => {
  const source = memorySource(zip);
  const entry = (await readZipEntries(source, LIMIT)).find((found) => found.name === name);
  if (!entry) throw new Error(`No ${name}`);
  return readZipEntry(source, entry);
};

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Offset of the first central directory record. */
const centralRecord = (zip: Uint8Array): number => {
  const end = zip.length - 22;
  return view(zip).getUint32(end + 16, true);
};

describe('reading a zip', () => {
  it('lists the entries with their declared sizes', async () => {
    const zip = zipOf({ 'data.json': strToU8('{}'), 'photos/a.jpg': new Uint8Array([1, 2, 3]) });
    expect((await entriesOf(zip)).map(({ name, size }) => ({ name, size }))).toEqual([
      { name: 'data.json', size: 2 },
      { name: 'photos/a.jpg', size: 3 },
    ]);
  });

  it.each([0, 6] as const)('reads the content, compression level %s', async (level) => {
    const text = 'abc'.repeat(1000);
    expect(await contentOf(zipOf({ 'a.txt': strToU8(text) }, level), 'a.txt')).toEqual(strToU8(text));
  });

  it('reads an empty entry', async () => {
    expect(await contentOf(zipOf({ 'a.txt': new Uint8Array() }), 'a.txt')).toEqual(new Uint8Array());
  });

  it.each([
    ['nothing', new Uint8Array()],
    ['text', strToU8('not a zip at all, just some text that is long enough to be read')],
  ])('refuses %s', async (_, bytes) => {
    await expect(entriesOf(bytes)).rejects.toThrow(ZipError);
  });

  it('refuses a cut off zip', async () => {
    const zip = zipOf({ 'a.txt': strToU8('abc') });
    await expect(entriesOf(zip.subarray(0, zip.length - 5))).rejects.toThrow(ZipError);
  });

  it('refuses more entries than allowed before reading them', async () => {
    const files = Object.fromEntries([1, 2, 3].map((n) => [`${n}.txt`, strToU8('x')]));
    await expect(entriesOf(zipOf(files), 2)).rejects.toThrow(ZipError);
  });

  it('refuses a changed byte of the content', async () => {
    const zip = zipOf({ 'a.txt': strToU8('abcdef') });
    zip[30 + 'a.txt'.length + 2] ^= 0xff;
    await expect(contentOf(zip, 'a.txt')).rejects.toThrow(ZipError);
  });

  it('stops a bomb at its declared size', async () => {
    const zip = zipOf({ 'a.txt': new Uint8Array(5_000_000) }, 6);
    view(zip).setUint32(centralRecord(zip) + 24, 1000, true);
    await expect(contentOf(zip, 'a.txt')).rejects.toThrow(ZipError);
  });

  it('refuses content shorter than declared', async () => {
    const zip = zipOf({ 'a.txt': strToU8('abc') });
    view(zip).setUint32(centralRecord(zip) + 24, 4, true);
    await expect(contentOf(zip, 'a.txt')).rejects.toThrow(ZipError);
  });

  it('refuses an encrypted entry', async () => {
    const zip = zipOf({ 'a.txt': strToU8('abc') });
    view(zip).setUint16(centralRecord(zip) + 8, 1, true);
    await expect(entriesOf(zip)).rejects.toThrow(ZipError);
  });

  it('refuses an unknown compression', async () => {
    const zip = zipOf({ 'a.txt': strToU8('abc') });
    view(zip).setUint16(centralRecord(zip) + 10, 14, true);
    await expect(entriesOf(zip)).rejects.toThrow(ZipError);
  });

  it('refuses an entry whose local name differs from the directory', async () => {
    const zip = zipOf({ 'a.txt': strToU8('abc') });
    zip[30] = 'b'.charCodeAt(0);
    await expect(contentOf(zip, 'a.txt')).rejects.toThrow(ZipError);
  });

  it('refuses a name given twice', async () => {
    const zip = zipOf({ 'a.txt': strToU8('abc'), 'b.txt': strToU8('abc') });
    const second = centralRecord(zip) + 46 + 'a.txt'.length;
    zip[second + 46] = 'a'.charCodeAt(0);
    await expect(entriesOf(zip)).rejects.toThrow(ZipError);
  });
});
