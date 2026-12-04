import net from 'node:net';

/**
 * Just enough of the ADB wire protocol to run `screencap -p` on a device with ADB over Wi-Fi.
 *
 * Used for ShellyElevate panels, which cannot send their screen over MQTT. Only ADB without authorisation
 * is supported (these panels' userdebug builds), and the only thing ever run is the screen capture.
 */
export const ADB_PORT = 5555;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_DATA = 256 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const id = (s: string) => Buffer.from(s, 'ascii').readUInt32LE(0);
const CNXN = id('CNXN');
const OPEN = id('OPEN');
const OKAY = id('OKAY');
const WRTE = id('WRTE');
const CLSE = id('CLSE');

export function adbMessage(command: number, arg0: number, arg1: number, data = Buffer.alloc(0)): Buffer {
  const h = Buffer.alloc(24);
  let sum = 0;
  for (const b of data) sum = (sum + b) >>> 0;
  [command, arg0, arg1, data.length, sum, (command ^ 0xffffffff) >>> 0].forEach((v, i) =>
    h.writeUInt32LE(v, i * 4),
  );
  return Buffer.concat([h, data]);
}

/** The screen as a PNG. `address` is "host" or "host:port". */
export function adbScreenshot(address: string, timeoutMs = 20_000): Promise<Buffer> {
  const m = /^(.*?)(?::(\d+))?$/.exec(address)!;
  const host = m[1].replace(/^\[|\]$/g, '');
  const port = Number(m[2] ?? ADB_PORT);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const chunks: Buffer[] = [];
    let size = 0;
    let pending = Buffer.alloc(0);
    let done = false;
    const finish = (error: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      const out = Buffer.concat(chunks);
      if (error) reject(new Error(error));
      else if (!out.subarray(0, 4).equals(PNG)) reject(new Error('The panel did not return a picture'));
      else resolve(out);
    };
    const timer = setTimeout(() => finish('The panel did not answer over ADB in time'), timeoutMs);

    socket.on('connect', () => socket.write(adbMessage(CNXN, 0x01000000, MAX_DATA, Buffer.from('host::\0'))));
    socket.on('error', () => finish('Cannot reach the panel over ADB (is ADB over Wi-Fi on?)'));
    socket.on('close', () => finish('The panel closed the ADB connection'));
    socket.on('data', (data: Buffer) => {
      pending = Buffer.concat([pending, data]);
      while (!done && pending.length >= 24) {
        const [command, arg0, , length] = [0, 4, 8, 12].map((o) => pending.readUInt32LE(o));
        if (length > MAX_DATA) return finish('Unexpected answer from the panel');
        if (pending.length < 24 + length) return;
        const body = pending.subarray(24, 24 + length);
        pending = pending.subarray(24 + length);
        if (command === CNXN) socket.write(adbMessage(OPEN, 1, 0, Buffer.from('exec:screencap -p\0')));
        else if (command === WRTE) {
          size += body.length;
          if (size > MAX_BYTES) return finish('The picture is too large');
          chunks.push(Buffer.from(body));
          socket.write(adbMessage(OKAY, 1, arg0));
        } else if (command === CLSE) return finish(null);
        else if (command !== OKAY)
          return finish('This panel asks for ADB authorisation, which is not supported');
      }
    });
  });
}
