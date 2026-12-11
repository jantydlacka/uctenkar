import { Inflate, strFromU8 } from 'fflate';

// Reads a ZIP through its central directory, one entry at a time, so a big file never has to be in memory whole.

/** Random access to the bytes of a file. */
export type ZipSource = { size: number; read: (offset: number, length: number) => Promise<Uint8Array> };

export type ZipEntry = {
  name: string;
  /** Declared uncompressed size. */
  size: number;
  compressedSize: number;
  method: number;
  crc: number;
  offset: number;
};

/** The file is not a ZIP that can be read safely. */
export class ZipError extends Error {}

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
/** For the name, the extra field and the comment of one central record; bounds the directory read whole. */
const MAX_FIELD = 255;
const STORED = 0;
const DEFLATED = 8;
const ENCRYPTED = 1;
const CHUNK = 1 << 20;

export const memorySource = (bytes: Uint8Array): ZipSource => ({
  size: bytes.length,
  read: async (offset, length) => bytes.slice(offset, offset + length),
});

const fail = (): never => {
  throw new ZipError();
};

const readExactly = async (source: ZipSource, offset: number, length: number): Promise<Uint8Array> => {
  if (offset < 0 || offset + length > source.size) fail();
  const bytes = await source.read(offset, length);
  if (bytes.length !== length) fail();
  return bytes;
};

// One character per byte, so names compare as bytes; anything but plain ASCII is refused later anyway.
const latin1 = (bytes: Uint8Array): string => strFromU8(bytes, true);

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const findEnd = async (source: ZipSource) => {
  const length = Math.min(source.size, END_SIZE + MAX_COMMENT);
  const tail = await readExactly(source, source.size - length, length);
  const view = viewOf(tail);
  for (let at = tail.length - END_SIZE; at >= 0; at -= 1) {
    if (view.getUint32(at, true) === END_SIGNATURE && at + END_SIZE + view.getUint16(at + 20, true) === tail.length) {
      return { view, at, offset: source.size - length + at };
    }
  }
  return fail();
};

/** Refuses ZIP64, split archives, encryption and compressions other than none and deflate. */
export const readZipEntries = async (source: ZipSource, maxEntries: number): Promise<ZipEntry[]> => {
  const end = await findEnd(source);
  const disk = end.view.getUint16(end.at + 4, true);
  const startDisk = end.view.getUint16(end.at + 6, true);
  const count = end.view.getUint16(end.at + 10, true);
  const directorySize = end.view.getUint32(end.at + 12, true);
  const directoryOffset = end.view.getUint32(end.at + 16, true);
  if (disk !== 0 || startDisk !== 0 || count !== end.view.getUint16(end.at + 8, true)) fail();
  if (count > maxEntries || directoryOffset + directorySize !== end.offset) fail();
  if (directorySize > count * (CENTRAL_SIZE + 3 * MAX_FIELD)) fail();

  const directory = await readExactly(source, directoryOffset, directorySize);
  const view = viewOf(directory);
  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + CENTRAL_SIZE > directory.length || view.getUint32(at, true) !== CENTRAL_SIGNATURE) fail();
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const [nameLength, extraLength, commentLength] = [28, 30, 32].map((field) => view.getUint16(at + field, true));
    if (Math.max(nameLength, extraLength, commentLength) > MAX_FIELD) fail();
    const next = at + CENTRAL_SIZE + nameLength + extraLength + commentLength;
    if (next > directory.length || flags & ENCRYPTED || (method !== STORED && method !== DEFLATED)) fail();
    const entry: ZipEntry = {
      name: latin1(directory.subarray(at + CENTRAL_SIZE, at + CENTRAL_SIZE + nameLength)),
      crc: view.getUint32(at + 16, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      method,
      offset: view.getUint32(at + 42, true),
    };
    if (entry.offset >= directoryOffset || names.has(entry.name)) fail();
    names.add(entry.name);
    entries.push(entry);
    at = next;
  }
  if (at !== directory.length) fail();
  return entries;
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** Never produces more than the declared size, so a bomb ends at its own declaration. */
export const readZipEntry = async (source: ZipSource, entry: ZipEntry): Promise<Uint8Array> => {
  const local = viewOf(await readExactly(source, entry.offset, LOCAL_SIZE));
  if (local.getUint32(0, true) !== LOCAL_SIGNATURE) fail();
  const nameLength = local.getUint16(26, true);
  if (latin1(await readExactly(source, entry.offset + LOCAL_SIZE, nameLength)) !== entry.name) fail();
  const start = entry.offset + LOCAL_SIZE + nameLength + local.getUint16(28, true);
  if (entry.method === STORED && entry.compressedSize !== entry.size) fail();

  const output = new Uint8Array(entry.size);
  let produced = 0;
  const take = (chunk: Uint8Array) => {
    if (produced + chunk.length > output.length) fail();
    output.set(chunk, produced);
    produced += chunk.length;
  };
  const inflate = new Inflate((chunk) => take(chunk));
  try {
    for (let done = 0; done < entry.compressedSize; done += CHUNK) {
      const length = Math.min(CHUNK, entry.compressedSize - done);
      const chunk = await readExactly(source, start + done, length);
      if (entry.method === STORED) take(chunk);
      else inflate.push(chunk, done + length === entry.compressedSize);
    }
    if (entry.method === DEFLATED && entry.compressedSize === 0) inflate.push(new Uint8Array(), true);
  } catch {
    fail();
  }
  if (produced !== entry.size || crc32(output) !== entry.crc) fail();
  return output;
};
