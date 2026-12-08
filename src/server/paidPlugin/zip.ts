import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import { PluginInstallError } from './errors';

export const MAX_PLUGIN_BYTES = 200 * 1024 * 1024;
export const MAX_PLUGIN_FILES = 2_000;
export interface ZipLimits { maxBytes: number; maxFiles: number }
export interface ZipEntry {
  name: string;
  kind: 'file' | 'directory' | 'special';
  size: number;
  compressedSize: number;
  method: 0 | 8;
  crc: number;
  dataOffset: number;
}
export interface ZipArchive { bytes: Buffer; entries: readonly ZipEntry[] }

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50, DESCRIPTOR = 0x08074b50;
const MAX_ENTRIES = 8_192, MAX_NAME_BYTES = 1_024;
const SUPPORTED_FLAGS = 0x080e; // UTF-8, data descriptor, and the deflate level bits.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const invalidZip = () => new PluginInstallError('zip', 'ZIP の一覧と本体が一致しないか、対応していない形式です');
const sizeLimit = () => new PluginInstallError('limit', 'ZIP の大きさまたはファイル数が上限を超えています');

function endOfCentralDirectory(bytes: Buffer): number {
  const first = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= first; offset--) {
    if (bytes.readUInt32LE(offset) === END && offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) return offset;
  }
  throw invalidZip();
}

function checkExtra(bytes: Buffer, offset: number, length: number): void {
  const end = offset + length;
  while (offset < end) {
    if (offset + 4 > end) throw invalidZip();
    const id = bytes.readUInt16LE(offset), size = bytes.readUInt16LE(offset + 2);
    // These fields can supply an alternate size, file type or link target.
    if (id === 0x0001 || id === 0x000d || id === 0x756e) throw invalidZip();
    offset += 4 + size;
  }
  if (offset !== end) throw invalidZip();
}

function entryKind(name: string, attrs: number): ZipEntry['kind'] {
  const type = (attrs >>> 16) & 0xf000;
  const directory = name.endsWith('/');
  if (attrs & 8 || (type !== 0 && type !== (directory ? 0x4000 : 0x8000)) || (!directory && (attrs & 16))) return 'special';
  return directory ? 'directory' : 'file';
}

function localRecord(bytes: Buffer, offset: number, limit: number, name: Buffer, flags: number, method: number,
  crc: number, compressedSize: number, size: number): { dataOffset: number; end: number } {
  if (offset + 30 > limit || bytes.readUInt32LE(offset) !== LOCAL
    || bytes.readUInt16LE(offset + 6) !== flags || bytes.readUInt16LE(offset + 8) !== method) throw invalidZip();
  const nameLength = bytes.readUInt16LE(offset + 26), extraLength = bytes.readUInt16LE(offset + 28);
  const dataOffset = offset + 30 + nameLength + extraLength;
  let end = dataOffset + compressedSize;
  if (end > limit || nameLength !== name.length || !bytes.subarray(offset + 30, offset + 30 + nameLength).equals(name)) throw invalidZip();
  checkExtra(bytes, offset + 30 + nameLength, extraLength);
  const sizesMatch = (position: number) => bytes.readUInt32LE(position) === crc
    && bytes.readUInt32LE(position + 4) === compressedSize && bytes.readUInt32LE(position + 8) === size;
  if (flags & 8) {
    for (const [at, value] of [[14, crc], [18, compressedSize], [22, size]] as const) {
      const local = bytes.readUInt32LE(offset + at);
      if (local !== 0 && local !== value) throw invalidZip();
    }
    if (end + 16 <= limit && bytes.readUInt32LE(end) === DESCRIPTOR && sizesMatch(end + 4)) end += 16;
    else if (end + 12 <= limit && sizesMatch(end)) end += 12;
    else throw invalidZip();
  } else if (!sizesMatch(offset + 14)) throw invalidZip();
  return { dataOffset, end };
}

/** Check ZIP32 container structure and declared sizes without inflating any entries. */
export function readZipIndex(bytes: Buffer, limits: ZipLimits): ZipArchive {
  if (bytes.length > limits.maxBytes) throw sizeLimit();
  const end = endOfCentralDirectory(bytes), count = bytes.readUInt16LE(end + 10);
  const central = bytes.readUInt32LE(end + 16), centralSize = bytes.readUInt32LE(end + 12);
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || bytes.readUInt16LE(end + 8) !== count
    || central + centralSize !== end || count * 46 > centralSize) throw invalidZip();
  if (count > MAX_ENTRIES) throw sizeLimit();
  const entries: ZipEntry[] = [], spans: Array<{ start: number; end: number }> = [];
  let position = central, total = 0, files = 0;
  for (let i = 0; i < count; i++) {
    if (position + 46 > end || bytes.readUInt32LE(position) !== CENTRAL) throw invalidZip();
    const flags = bytes.readUInt16LE(position + 8), method = bytes.readUInt16LE(position + 10);
    const crc = bytes.readUInt32LE(position + 16), compressedSize = bytes.readUInt32LE(position + 20), size = bytes.readUInt32LE(position + 24);
    const nameLength = bytes.readUInt16LE(position + 28), extraLength = bytes.readUInt16LE(position + 30);
    const next = position + 46 + nameLength + extraLength + bytes.readUInt16LE(position + 32);
    if (next > end || !nameLength || bytes.readUInt16LE(position + 34) !== 0 || flags & ~SUPPORTED_FLAGS || (method !== 0 && method !== 8)) throw invalidZip();
    if (nameLength > MAX_NAME_BYTES) throw sizeLimit();
    const nameBytes = bytes.subarray(position + 46, position + 46 + nameLength);
    let name: string;
    try { name = utf8.decode(nameBytes); } catch { throw invalidZip(); }
    const kind = entryKind(name, bytes.readUInt32LE(position + 38));
    if (kind !== 'directory') files++;
    total += size;
    if (files > limits.maxFiles || total > limits.maxBytes) throw sizeLimit();
    if ((method === 0 && size !== compressedSize) || (kind === 'directory' && size !== 0)) throw invalidZip();
    checkExtra(bytes, position + 46 + nameLength, extraLength);
    const start = bytes.readUInt32LE(position + 42);
    const local = localRecord(bytes, start, central, nameBytes, flags, method, crc, compressedSize, size);
    spans.push({ start, end: local.end });
    entries.push({ name, kind, size, compressedSize, method, crc, dataOffset: local.dataOffset });
    position = next;
  }
  if (position !== end) throw invalidZip();
  let boundary = 0;
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start !== boundary) throw invalidZip();
    boundary = span.end;
  }
  if (boundary !== central) throw invalidZip();
  return { bytes, entries };
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let i = 0; i < 8; i++) byte = (byte >>> 1) ^ (byte & 1 ? 0xedb88320 : 0);
  return byte;
});
const CHUNK_SIZE = 64 * 1024;
function* chunks(archive: ZipArchive, entry: ZipEntry): Iterable<Buffer> {
  const end = entry.dataOffset + entry.compressedSize;
  for (let offset = entry.dataOffset; offset < end; offset += CHUNK_SIZE)
    yield archive.bytes.subarray(offset, Math.min(end, offset + CHUNK_SIZE));
}

/** Inflate/write a bounded entry. The signed content hash is checked by the installer while writing. */
export async function streamZipEntry(archive: ZipArchive, entry: ZipEntry, write: (chunk: Buffer) => void | Promise<void>,
  signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const inflater = entry.method === 8 ? createInflateRaw() : undefined;
  const input = inflater ? Readable.from(chunks(archive, entry), { objectMode: false }) : undefined;
  const stream = inflater && input ? input.pipe(inflater) : chunks(archive, entry);
  let size = 0, crc = 0xffffffff;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      signal?.throwIfAborted();
      size += chunk.length;
      if (size > entry.size) throw sizeLimit();
      for (const byte of chunk) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 255]!;
      await write(chunk);
    }
  } catch (error) {
    if (error instanceof Error && /^Z_/.test(String((error as NodeJS.ErrnoException).code))) throw invalidZip();
    throw error;
  } finally {
    input?.destroy();
    inflater?.destroy();
  }
  if (size !== entry.size || ((crc ^ 0xffffffff) >>> 0) !== entry.crc || (inflater && inflater.bytesWritten !== entry.compressedSize)) throw invalidZip();
}

export async function readZipEntry(archive: ZipArchive, entry: ZipEntry, limit: number, signal?: AbortSignal): Promise<Buffer> {
  if (entry.size > limit) throw sizeLimit();
  const bytes = Buffer.allocUnsafe(entry.size);
  let offset = 0;
  await streamZipEntry(archive, entry, chunk => { offset += chunk.copy(bytes, offset); }, signal);
  return bytes;
}
