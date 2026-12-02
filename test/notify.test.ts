import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SecretBox } from '../src/server/crypto.js';
import { sendToChannel, type Notification } from '../src/server/services/notify.js';
import type { Ctx } from '../src/server/context.js';

interface Hit {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
const hits: Hit[] = [];
let server: http.Server;
let base = '';
const box = new SecretBox('test');
const ctx = { box, cfg: { publicUrl: 'https://kh.test', smtp: {} } } as unknown as Ctx;
const note: Notification = {
  title: 'Tab 1 is offline',
  message: 'No heartbeat for 6 min',
  severity: 'warning',
  kind: 'offline',
  device: { id: 'abc', name: 'Tab 1' },
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      hits.push({ url: req.url ?? '', headers: req.headers, body });
      res.statusCode = req.url?.includes('fail') ? 500 : 200;
      res.end('ok');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('notification channels', () => {
  it('posts a signed JSON webhook', async () => {
    await sendToChannel(
      ctx,
      {
        id: 1,
        name: 'w',
        type: 'webhook',
        enabled: true,
        config: { url: `${base}/hook`, secret_enc: box.encrypt('shh') },
      },
      note,
    );
    const h = hits.at(-1)!;
    const payload = JSON.parse(h.body);
    expect(payload).toMatchObject({
      kind: 'offline',
      title: 'Tab 1 is offline',
      url: 'https://kh.test/devices/abc',
    });
    const sig = crypto.createHmac('sha256', 'shh').update(h.body).digest('hex');
    expect(h.headers['x-kioskhub-signature']).toBe(`sha256=${sig}`);
  });

  it('posts to ntfy with title, priority and token', async () => {
    await sendToChannel(
      ctx,
      {
        id: 2,
        name: 'n',
        type: 'ntfy',
        enabled: true,
        config: { url: `${base}/kiosks`, token_enc: box.encrypt('tk_1') },
      },
      note,
    );
    const h = hits.at(-1)!;
    expect(h.url).toBe('/kiosks');
    expect(h.body).toBe('No heartbeat for 6 min');
    expect(h.headers.title).toBe('Tab 1 is offline');
    expect(h.headers.priority).toBe('high');
    expect(h.headers.authorization).toBe('Bearer tk_1');
  });

  it('reports failures', async () => {
    await expect(
      sendToChannel(
        ctx,
        { id: 3, name: 'w', type: 'webhook', enabled: true, config: { url: `${base}/fail` } },
        note,
      ),
    ).rejects.toThrow(/500/);
    await expect(
      sendToChannel(ctx, { id: 4, name: 'e', type: 'email', enabled: true, config: { to: 'a@b.c' } }, note),
    ).rejects.toThrow(/SMTP/);
  });
});
