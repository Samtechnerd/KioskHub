import yauzl from 'yauzl';

export interface ApkInfo {
  packageName: string;
  versionName: string;
  versionCode: number | null;
}

/** Read AndroidManifest.xml (binary AXML) out of an APK and return package/version. */
export async function readApkInfo(file: string): Promise<ApkInfo | null> {
  const manifest = await extractEntry(file, 'AndroidManifest.xml').catch(() => null);
  if (!manifest) return null;
  try {
    return parseManifest(manifest);
  } catch {
    return null;
  }
}

function extractEntry(file: string, name: string): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err);
      let found = false;
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName !== name) return zip.readEntry();
        found = true;
        if (entry.uncompressedSize > 8 * 1024 * 1024) {
          zip.close();
          return resolve(null);
        }
        zip.openReadStream(entry, (e2, stream) => {
          if (e2 || !stream) return reject(e2);
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => {
            zip.close();
            resolve(Buffer.concat(chunks));
          });
          stream.on('error', reject);
        });
      });
      zip.on('end', () => {
        if (!found) resolve(null);
      });
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

const RES_STRING_POOL = 0x0001;
const RES_XML_START_ELEMENT = 0x0102;
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

export function parseManifest(buf: Buffer): ApkInfo | null {
  if (buf.readUInt16LE(0) !== 0x0003) return null;
  let off = buf.readUInt16LE(2);
  let strings: string[] = [];
  while (off + 8 <= buf.length) {
    const type = buf.readUInt16LE(off);
    const headerSize = buf.readUInt16LE(off + 2);
    const size = buf.readUInt32LE(off + 4);
    if (size < 8) break;
    if (type === RES_STRING_POOL) {
      strings = readStringPool(buf, off);
    } else if (type === RES_XML_START_ELEMENT) {
      const name = strings[buf.readUInt32LE(off + 20)];
      if (name === 'manifest') {
        const attrStart = buf.readUInt16LE(off + 24);
        const attrSize = buf.readUInt16LE(off + 26);
        const attrCount = buf.readUInt16LE(off + 28);
        const base = off + headerSize + attrStart;
        const out: ApkInfo = { packageName: '', versionName: '', versionCode: null };
        for (let i = 0; i < attrCount; i++) {
          const a = base + i * attrSize;
          const attrName = strings[buf.readUInt32LE(a + 4)];
          const raw = buf.readInt32LE(a + 8);
          const dataType = buf.readUInt8(a + 15);
          const data = buf.readUInt32LE(a + 16);
          const asString = raw >= 0 ? strings[raw] : dataType === TYPE_STRING ? strings[data] : undefined;
          if (attrName === 'package') out.packageName = asString ?? '';
          else if (attrName === 'versionName') out.versionName = asString ?? '';
          else if (attrName === 'versionCode') {
            out.versionCode =
              dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX
                ? data
                : asString
                  ? Number(asString) || null
                  : null;
          }
        }
        return out;
      }
    }
    off += size;
  }
  return null;
}

function readStringPool(buf: Buffer, off: number): string[] {
  const headerSize = buf.readUInt16LE(off + 2);
  const count = buf.readUInt32LE(off + 8);
  const flags = buf.readUInt32LE(off + 16);
  const stringsStart = buf.readUInt32LE(off + 20);
  const utf8 = (flags & 0x100) !== 0;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const so = buf.readUInt32LE(off + headerSize + i * 4);
    let p = off + stringsStart + so;
    if (utf8) {
      // utf16 length (skip), then utf8 byte length
      let n = buf.readUInt8(p);
      p += n & 0x80 ? 2 : 1;
      n = buf.readUInt8(p);
      if (n & 0x80) {
        n = ((n & 0x7f) << 8) | buf.readUInt8(p + 1);
        p += 2;
      } else p += 1;
      out.push(buf.toString('utf8', p, p + n));
    } else {
      let n = buf.readUInt16LE(p);
      if (n & 0x8000) {
        n = ((n & 0x7fff) << 16) | buf.readUInt16LE(p + 2);
        p += 4;
      } else p += 2;
      out.push(buf.toString('utf16le', p, p + n * 2));
    }
  }
  return out;
}
