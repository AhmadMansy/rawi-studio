import fs from 'node:fs';
import zlib from 'node:zlib';

/* Small zip reader and writer (stored and deflated entries, no zip64), shared by EPUB books and bundles. */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

export function readZip(buf: Buffer): Map<string, ZipEntry> {
  // End of central directory: last 22+ bytes, signature 0x06054b50.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error('Not a zip or EPUB file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip directory.');
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    // Data starts after the local header, whose name/extra lengths may differ from the central ones.
    const offset = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    out.set(name, { name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The bytes of an entry, at most `max` (a damaged or hostile file must not fill the memory). */
export function zipData(buf: Buffer, e: ZipEntry, max = 1024 * 1024 * 1024): Buffer {
  const raw = buf.subarray(e.offset, e.offset + e.compressedSize);
  if (e.method === 0) return raw;
  if (e.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: max });
  throw new Error(`Unsupported zip compression (${e.method}).`);
}

const LIMIT = 0xffffffff;

/** Write a zip entry by entry, so only one file is in memory at a time. */
export function writeZip(
  file: string,
  entries: Iterable<{ name: string; data: () => Buffer; deflate?: boolean }>,
): number {
  const tmp = `${file}.part`;
  const fd = fs.openSync(tmp, 'w');
  let pos = 0;
  const put = (b: Buffer) => {
    // writeSync may write less than asked.
    for (let n = 0; n < b.length; ) n += fs.writeSync(fd, b, n);
    pos += b.length;
    if (pos > LIMIT) throw new Error('The bundle would be larger than 4 GB. Keep only approved takes.');
  };
  try {
    const central: Buffer[] = [];
    for (const e of entries) {
      const data = e.data();
      const body = e.deflate ? zlib.deflateRawSync(data) : data;
      const name = Buffer.from(e.name, 'utf8');
      const offset = pos;
      const common = Buffer.alloc(26);
      common.writeUInt16LE(20, 0); // version needed
      common.writeUInt16LE(0x0800, 2); // UTF-8 names
      common.writeUInt16LE(e.deflate ? 8 : 0, 4);
      common.writeUInt16LE(0x21, 8); // 1980-01-01: no timestamps, so equal content gives equal files
      common.writeUInt32LE(zlib.crc32(data), 10);
      common.writeUInt32LE(body.length, 14);
      common.writeUInt32LE(data.length, 18);
      common.writeUInt16LE(name.length, 22);
      put(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, name]));
      put(body);
      const tail = Buffer.alloc(14);
      tail.writeUInt32LE(offset, 10);
      central.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, name]));
      if (central.length > 65_000) throw new Error('Too many files for one bundle. Keep only approved takes.');
    }
    const start = pos;
    const dir = Buffer.concat(central);
    put(dir);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(start, 16);
    put(end);
    fs.closeSync(fd);
    fs.renameSync(tmp, file);
    return pos;
  } catch (e) {
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
