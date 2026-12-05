/**
 * End-to-end tests of the device protocol and the dashboard API, against a real Postgres.
 * The "device" side sends exactly what the FreeKiosk app's CloudSyncService/CloudCommandService send.
 *
 *   TEST_DATABASE_URL=postgres://user:pass@localhost:55432/kioskhub_test npm test
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/server/config.js';
import { buildApp, type App } from '../src/server/app.js';

const DB = process.env.TEST_DATABASE_URL;
const d = DB ? describe : describe.skip;

let app: App;
let base = '';
let cookie = '';
const BOOT = 'TEST-BOOTSTRAP-TOKEN';

async function api(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* binary or empty */
  }
  return { status: res.status, data, res };
}

/** A fake app instance. */
class Device {
  id = '';
  key = '';
  configVersion = 0;
  config: Record<string, any> = {
    general: { url: 'https://start.test' },
    advanced: { restApi: { enabled: false } },
  };
  async enroll(token: string) {
    const r = await api('POST', '/api/v1/devices/enroll/', {
      token,
      device_info: {
        model: 'TestTab',
        manufacturer: 'Acme',
        android_version: '14',
        app_version: '2.1.0',
        serial_number: '',
        capabilities: ['screen'],
        form_factor: 'tablet',
      },
    });
    if (r.status === 200) {
      this.id = r.data.device_id;
      this.key = r.data.api_key;
    }
    return r;
  }
  auth() {
    return { Authorization: `Bearer ${this.key}` };
  }
  heartbeat(extra: Record<string, unknown> = {}) {
    return api(
      'POST',
      `/api/v1/devices/${this.id}/heartbeat/`,
      {
        battery: { level: 64, charging: false },
        network: {
          wifi_ssid: 'Lab',
          wifi_signal_dbm: -50,
          ethernet_connected: false,
          ip_address: '10.0.0.9',
        },
        display: { screen_on: true, brightness: 0.5 },
        app: { current_url: this.config.general.url, kiosk_mode: true, device_owner: true, capabilities: [] },
        system: {
          app_version: '2.1.0',
          model: 'TestTab',
          manufacturer: 'Acme',
          uptime_seconds: 1000,
          free_storage_mb: 5000,
        },
        config: this.config,
        config_version: this.configVersion,
        config_updated_at: new Date().toISOString(),
        sensitive_config: {
          pin: null,
          mqttPassword: 'mqtt-secret',
          restApiKey: 'rest-secret',
          httpBasicAuthPassword: '',
        },
        ...extra,
      },
      this.auth(),
    );
  }
}

d('device protocol and API', () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: DB });
    await admin.connect();
    await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await admin.end();
    // Start from a clean configuration whatever the shell exported.
    for (const k of [
      'ADMIN_EMAIL',
      'ADMIN_PASSWORD',
      'MQTT_URL',
      'SMTP_HOST',
      'AUTO_THUMBNAILS',
      'ORG_NAME',
      'COOKIE_SECURE',
    ]) {
      delete process.env[k];
    }
    process.env.DATABASE_URL = DB;
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-test-'));
    process.env.BACKGROUND_JOBS = 'false';
    process.env.BOOTSTRAP_ENROLL_TOKEN = BOOT;
    process.env.APP_SECRET = 'test-secret';
    process.env.LOG_LEVEL = 'error';
    process.env.PUBLIC_URL = 'https://kiosk.example.test';
    app = await buildApp(loadConfig());
    await app.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.app.server.address() as { port: number };
    base = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(async () => {
    await app?.close();
  });

  it('starts in setup mode and creates the first admin once', async () => {
    expect((await api('GET', '/api/auth/status')).data.setupRequired).toBe(true);
    expect((await api('GET', '/api/devices')).status).toBe(401);
    const r = await api('POST', '/api/auth/setup', { email: 'admin@test', password: 'password123' });
    expect(r.status).toBe(200);
    cookie = (r.res.headers.get('set-cookie') ?? '').split(';')[0];
    expect(cookie).toMatch(/^kh_session=/);
    expect(r.res.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(
      (await api('POST', '/api/auth/setup', { email: 'evil@test', password: 'password123' })).status,
    ).toBe(409);
    expect((await api('GET', '/api/auth/status')).data.user.role).toBe('admin');
  });

  it('refuses a bad enrollment token with an {error}', async () => {
    const r = await new Device().enroll('NOPE-NOPE');
    expect(r.status).toBe(403);
    expect(typeof r.data.error).toBe('string');
  });

  it('enrolls with a one-time dashboard token (QR payload carries url + token)', async () => {
    const t = await api('POST', '/api/enrollment-tokens', { label: 'test', max_uses: 1 });
    expect(t.status).toBe(200);
    expect(JSON.parse(t.data.qr_payload)).toEqual({ url: 'https://kiosk.example.test', token: t.data.token });
    expect(t.data.qr_svg).toContain('<svg');
    const dev = new Device();
    const r = await dev.enroll(t.data.token.toLowerCase()); // typed in lower case on the tablet
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({
      device_id: expect.any(String),
      api_key: expect.stringMatching(/^khd_/),
      organization_name: expect.any(String),
    });
    expect((await new Device().enroll(t.data.token)).status).toBe(403); // used up
  });

  let dev: Device;
  it('accepts heartbeats, stores telemetry and keeps only the REST key, encrypted', async () => {
    dev = new Device();
    expect((await dev.enroll(BOOT)).status).toBe(200);
    expect((await new Device().enroll(BOOT)).status).toBe(200); // bootstrap token is reusable

    const unauth = await api(
      'POST',
      `/api/v1/devices/${dev.id}/heartbeat/`,
      {},
      { Authorization: 'Bearer wrong' },
    );
    expect(unauth.status).toBe(401);

    const hb = await dev.heartbeat();
    expect(hb.status).toBe(200);
    expect(hb.data).toMatchObject({
      status: 'ok',
      pending_commands: 0,
      sync_action: 'none',
      force_unenroll: false,
    });
    expect(hb.data).not.toHaveProperty('playlist_version');
    expect(new Date(hb.data.server_time).getTime()).toBeGreaterThan(0);

    const list = await api('GET', '/api/devices');
    const row = list.data.find((x: any) => x.id === dev.id);
    expect(row.online).toBe(true);
    expect(row.telemetry.battery.level).toBe(64);
    expect(JSON.stringify(row)).not.toContain('mqtt-secret');

    const raw = await app.ctx.db.query('SELECT rest_api_key_enc, telemetry FROM devices WHERE id = $1', [
      dev.id,
    ]);
    expect(raw.rows[0].rest_api_key_enc).not.toContain('rest-secret');
    expect(app.ctx.box.decrypt(raw.rows[0].rest_api_key_enc)).toBe('rest-secret');
    expect(JSON.stringify(raw.rows[0])).not.toContain('mqtt-secret');
  });

  it('delivers a queued command once and records its result', async () => {
    const c = await api('POST', '/api/commands', { type: 'reload', device_ids: [dev.id] });
    expect(c.status).toBe(200);
    const id = c.data.commands[0].id;
    expect((await dev.heartbeat()).data.pending_commands).toBe(1);
    const q = await api('GET', `/api/v1/devices/${dev.id}/commands/`, undefined, dev.auth());
    expect(q.data.commands).toEqual([
      { id, type: 'reload', params: {}, created_at: expect.any(String), expires_at: expect.any(String) },
    ]);
    expect(
      (await api('GET', `/api/v1/devices/${dev.id}/commands/`, undefined, dev.auth())).data.commands,
    ).toEqual([]);
    const res = await api(
      'POST',
      `/api/v1/commands/${id}/result/`,
      { status: 'success', result: { executed: true }, error_message: '' },
      dev.auth(),
    );
    expect(res.status).toBe(200);
    const log = await api('GET', `/api/commands?device_id=${dev.id}`);
    expect(log.data.find((x: any) => x.id === id)).toMatchObject({
      status: 'success',
      result: { executed: true },
    });
    // Unknown command id: final 4xx so the app stops retrying.
    expect(
      (
        await api(
          'POST',
          `/api/v1/commands/00000000-0000-0000-0000-000000000000/result/`,
          { status: 'success' },
          dev.auth(),
        )
      ).status,
    ).toBe(404);
  });

  it('records a failed command with its reason', async () => {
    const c = await api('POST', '/api/commands', { type: 'reboot', device_ids: [dev.id] });
    const id = c.data.commands[0].id;
    await api('GET', `/api/v1/devices/${dev.id}/commands/`, undefined, dev.auth());
    await api(
      'POST',
      `/api/v1/commands/${id}/result/`,
      { status: 'error', result: null, error_message: 'Reboot requires Device Owner mode' },
      dev.auth(),
    );
    const log = await api('GET', `/api/commands?device_id=${dev.id}`);
    expect(log.data.find((x: any) => x.id === id)).toMatchObject({
      status: 'error',
      error_message: 'Reboot requires Device Owner mode',
    });
  });

  it('redacts secret params once the device has them', async () => {
    const c = await api('POST', '/api/commands', {
      type: 'add_wifi_network',
      params: { ssid: 'Guest', password: 'wifi-pass' },
      device_ids: [dev.id],
    });
    const q = await api('GET', `/api/v1/devices/${dev.id}/commands/`, undefined, dev.auth());
    expect(q.data.commands[0].params).toEqual({ ssid: 'Guest', password: 'wifi-pass' });
    const log = await api('GET', `/api/commands?device_id=${dev.id}`);
    expect(log.data.find((x: any) => x.id === c.data.commands[0].id).params.password).toBe('***');
  });

  it('pushes a URL change through config sync and completes when applied', async () => {
    const c = await api('POST', '/api/commands', {
      type: 'set_url',
      params: { url: 'https://new.test/page' },
      device_ids: [dev.id],
    });
    const id = c.data.commands[0].id;
    const hb = await dev.heartbeat();
    expect(hb.data.sync_action).toBe('apply');
    expect(hb.data.config.general.url).toBe('https://new.test/page');
    // Everything else the device reported is kept.
    expect(hb.data.config.advanced.restApi.enabled).toBe(false);
    expect(hb.data.config_version).toBeGreaterThan(dev.configVersion);
    expect(hb.data.sensitive_config).toBeNull();
    // The app applies it and reports the new version.
    dev.config = hb.data.config;
    dev.configVersion = hb.data.config_version;
    const hb2 = await dev.heartbeat();
    expect(hb2.data.sync_action).toBe('none');
    const log = await api('GET', `/api/commands?device_id=${dev.id}`);
    expect(log.data.find((x: any) => x.id === id).status).toBe('success');
  });

  it('puts a kiosk in maintenance mode and gives it its page back afterwards', async () => {
    const tab = new Device();
    tab.config = {
      general: {
        url: 'https://home.test/dash',
        displayMode: 'webview',
        urlRotation: { enabled: true, list: [] },
      },
    };
    expect((await tab.enroll(BOOT)).status).toBe(200);
    expect((await tab.heartbeat()).data.sync_action).toBe('none');

    const on = await api('POST', '/api/maintenance', {
      on: true,
      message: 'Out of order – back soon',
      device_ids: [tab.id],
    });
    expect(on.status).toBe(200);
    let hb = await tab.heartbeat();
    expect(hb.data.sync_action).toBe('apply');
    expect(hb.data.config.general.url).toBe(
      `https://kiosk.example.test/api/v1/kiosk-message/#${encodeURIComponent('Out of order – back soon')}`,
    );
    expect(hb.data.config.general.urlRotation.enabled).toBe(false);
    tab.config = hb.data.config;
    tab.configVersion = hb.data.config_version;
    expect((await tab.heartbeat()).data.sync_action).toBe('none');
    const shown = await api('GET', `/api/devices/${tab.id}`);
    expect(shown.data.maintenance.message).toBe('Out of order – back soon');

    // The page it shows is public and self-contained.
    const page = await fetch(`${base}/api/v1/kiosk-message/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('location.hash');

    // Switching it on again (new text) keeps the original page to go back to.
    await api('POST', '/api/maintenance', { on: true, message: 'Closed', device_ids: [tab.id] });
    hb = await tab.heartbeat();
    expect(hb.data.config.general.url).toContain('#Closed');
    tab.config = hb.data.config;
    tab.configVersion = hb.data.config_version;

    await api('POST', '/api/maintenance', { on: false, device_ids: [tab.id] });
    hb = await tab.heartbeat();
    expect(hb.data.sync_action).toBe('apply');
    expect(hb.data.config.general.url).toBe('https://home.test/dash');
    expect(hb.data.config.general.urlRotation.enabled).toBe(true);
    tab.config = hb.data.config;
    tab.configVersion = hb.data.config_version;
    expect((await tab.heartbeat()).data.sync_action).toBe('none');
    const off = await api('GET', `/api/devices/${tab.id}`);
    expect(off.data.maintenance).toBeNull();

    // Once applied, the old page is no longer forced: a later push leaves the device's own URL alone.
    tab.config.general.url = 'https://changed-on-tablet.test';
    await api('POST', '/api/commands', { type: 'push_config', params: {}, device_ids: [tab.id] });
    hb = await tab.heartbeat();
    expect(hb.data.config.general.url).toBe('https://changed-on-tablet.test');
    await api('DELETE', `/api/devices/${tab.id}?now=1`);
  });

  it('applies group profiles, device overrides and the PIN in order', async () => {
    const p = await api('POST', '/api/profiles', {
      name: 'Lobby',
      config: { general: { url: 'https://profile.test' }, display: { defaultBrightness: 0.3 } },
      pin: '2468',
    });
    const g = await api('POST', '/api/groups', { name: 'Lobby', profile_id: p.data.id });
    await api('POST', `/api/groups/${g.data.id}/members`, { device_ids: [dev.id] });
    const hb = await dev.heartbeat();
    expect(hb.data.sync_action).toBe('apply');
    // The device override (set_url above) wins over the group profile.
    expect(hb.data.config.general.url).toBe('https://new.test/page');
    expect(hb.data.config.display.defaultBrightness).toBe(0.3);
    expect(hb.data.sensitive_config).toEqual({ pin: '2468' });
    dev.config = hb.data.config;
    dev.configVersion = hb.data.config_version;
    expect((await dev.heartbeat()).data.sync_action).toBe('none');

    // Editing the profile pushes again.
    await api('PUT', `/api/profiles/${p.data.id}`, {
      name: 'Lobby',
      config: { display: { defaultBrightness: 0.9 } },
    });
    const hb3 = await dev.heartbeat();
    expect(hb3.data.sync_action).toBe('apply');
    expect(hb3.data.config.display.defaultBrightness).toBe(0.9);
    dev.config = hb3.data.config;
    dev.configVersion = hb3.data.config_version;
  });

  it('runs a command on a whole group', async () => {
    const groups = await api('GET', '/api/groups');
    const g = groups.data.find((x: any) => x.name === 'Lobby');
    const r = await api('POST', '/api/commands', { type: 'screen_off', group_id: g.id });
    expect(r.data.commands).toHaveLength(1);
    expect(r.data.commands[0].device_id).toBe(dev.id);
  });

  it('accepts a screenshot upload and serves it to the dashboard', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const form = new FormData();
    form.append('image', new Blob([png], { type: 'image/png' }), 'screenshot.png');
    form.append('captured_at', new Date().toISOString());
    const up = await fetch(`${base}/api/v1/devices/${dev.id}/screenshot/`, {
      method: 'POST',
      headers: dev.auth(),
      body: form,
    });
    expect(up.status).toBe(200);
    const list = await api('GET', `/api/devices/${dev.id}/screenshots`);
    expect(list.data).toHaveLength(1);
    const img = await fetch(`${base}/api/screenshots/${list.data[0].id}`, { headers: { Cookie: cookie } });
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await img.arrayBuffer()).equals(png)).toBe(true);
    // Not without a session.
    expect((await fetch(`${base}/api/screenshots/${list.data[0].id}`)).status).toBe(401);
  });

  it('distributes an APK only to the devices asked to install it', async () => {
    const form = new FormData();
    form.append('package_name', 'com.example.app');
    form.append('version_name', '9.9');
    form.append('file', new Blob([Buffer.from('fake apk bytes')]), 'app.apk');
    const up = await fetch(`${base}/api/apks`, { method: 'POST', headers: { Cookie: cookie }, body: form });
    expect(up.status).toBe(200);
    const apk = await up.json();
    await api('POST', '/api/commands', {
      type: 'install_apk',
      params: { apk_id: apk.id },
      device_ids: [dev.id],
    });

    const u = await api('GET', `/api/v1/devices/${dev.id}/updates/`, undefined, dev.auth());
    expect(u.data).toHaveLength(1);
    expect(u.data[0]).toMatchObject({ package_name: 'com.example.app', version_name: '9.9' });
    expect(u.data[0].download_url).toMatch(/^https:\/\/kiosk\.example\.test\/api\/v1\/devices\//);
    const dl = new URL(u.data[0].download_url).pathname;
    const file = await fetch(`${base}${dl}`, { headers: dev.auth() });
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('fake apk bytes');
    expect((await fetch(`${base}${dl}`)).status).toBe(401);

    const other = new Device();
    await other.enroll(BOOT);
    const stolen = await fetch(`${base}${dl.replace(dev.id, other.id)}`, { headers: other.auth() });
    expect(stolen.status).toBe(404);

    await api(
      'POST',
      `/api/v1/commands/${u.data[0].command_id}/result/`,
      { status: 'success', result: { install_status: 'success' } },
      dev.auth(),
    );
    const installs = await api('GET', `/api/apks/${apk.id}/installs`);
    expect(installs.data[0].status).toBe('success');
  });

  it('builds a factory-reset setup QR that enrolls into this server', async () => {
    const form = new FormData();
    form.append('package_name', 'com.freekiosk');
    form.append('version_name', '2.1.0');
    form.append('file', new Blob([Buffer.from('freekiosk apk bytes')]), 'freekiosk.apk');
    const apk = await (
      await fetch(`${base}/api/apks`, { method: 'POST', headers: { Cookie: cookie }, body: form })
    ).json();

    const r = await api('POST', '/api/enrollment-tokens', {
      max_uses: 5,
      provisioning: { apk_id: apk.id, wifi_ssid: 'Shop', wifi_password: 'pw123456', wifi_security: 'WPA' },
    });
    expect(r.status).toBe(200);
    expect(r.data.provisioning_qr_svg).toContain('<svg');
    const p = JSON.parse(r.data.provisioning_payload);
    const X = 'android.app.extra.PROVISIONING_';
    expect(p[`${X}DEVICE_ADMIN_COMPONENT_NAME`]).toBe('com.freekiosk/com.freekiosk.DeviceAdminReceiver');
    expect(p[`${X}ADMIN_EXTRAS_BUNDLE`]).toEqual({
      enroll_token: r.data.token,
      cloud_url: 'https://kiosk.example.test',
    });
    expect(p[`${X}WIFI_SSID`]).toBe('Shop');
    const sha = (await import('node:crypto')).createHash('sha256').update('freekiosk apk bytes').digest();
    expect(p[`${X}DEVICE_ADMIN_PACKAGE_CHECKSUM`]).toBe(sha.toString('base64url'));

    // The setup wizard downloads it without credentials, from exactly that URL.
    const dl = new URL(p[`${X}DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION`]).pathname;
    const file = await fetch(`${base}${dl}`);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('freekiosk apk bytes');
    expect((await fetch(`${base}${dl.replace(/[0-9a-f]{64}/, '0'.repeat(64))}`)).status).toBe(404);

    // The token in the QR enrolls a device like any other.
    expect((await new Device().enroll(r.data.token)).status).toBe(200);
  });

  it('refuses a setup QR for an APK that is not FreeKiosk', async () => {
    const apks = await api('GET', '/api/apks');
    const other = apks.data.find((a: any) => a.package_name === 'com.example.app');
    const r = await api('POST', '/api/enrollment-tokens', { provisioning: { apk_id: other.id } });
    expect(r.status).toBe(400);
    // Its file is not publicly downloadable either.
    const sha = (await app.ctx.db.query('SELECT sha256 FROM apks WHERE id = $1', [other.id])).rows[0].sha256;
    expect((await fetch(`${base}/api/v1/provisioning/apk/${other.id}/${sha}/`)).status).toBe(404);
  });

  it('streams the live view and forwards remote keys over the LAN bridge', async () => {
    const http = await import('node:http');
    const hits: string[] = [];
    const bodies: string[] = [];
    const tablet = http.createServer(async (req, res) => {
      if (req.headers['x-api-key'] !== 'rest-secret') {
        res.statusCode = 401;
        return res.end('{}');
      }
      hits.push(`${req.method} ${req.url}`);
      let b = '';
      for await (const c of req) b += c;
      if (req.url === '/api/js') bodies.push(JSON.parse(b).code);
      if (req.url === '/api/screenshot') {
        res.setHeader('Content-Type', 'image/png');
        return res.end(Buffer.from('PNGDATA'));
      }
      res.setHeader('Content-Type', 'application/json');
      res.end('{"success":true}');
    });
    await new Promise<void>((r) => tablet.listen(0, '127.0.0.1', r));
    const port = (tablet.address() as { port: number }).port;

    const t = new Device();
    await t.enroll(BOOT);
    t.config = { general: { url: 'https://x.test' }, advanced: { restApi: { enabled: true, port } } };
    // The heartbeat reports ip 10.0.0.9; point it at the fake tablet.
    await t.heartbeat({ network: { ip_address: '127.0.0.1' } });

    const img = await fetch(`${base}/api/devices/${t.id}/lan/screenshot`, { headers: { Cookie: cookie } });
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await img.arrayBuffer()).toString()).toBe('PNGDATA');

    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { key: 'left' })).status).toBe(200);
    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { keyboard: 'backspace' })).status).toBe(
      200,
    );
    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { text: 'hello' })).status).toBe(200);
    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { tap: { x: 0.25, y: 0.5 } })).status).toBe(
      200,
    );
    expect(
      (await api('POST', `/api/devices/${t.id}/lan/remote`, { scroll: { x: 0.5, y: 0.5, dx: 0, dy: 0.4 } }))
        .status,
    ).toBe(200);
    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { tap: { x: 2, y: 0.5 } })).status).toBe(
      400,
    );
    expect(
      (await api('POST', `/api/devices/${t.id}/lan/remote`, { tap: { x: '1;alert(1)', y: 0 } })).status,
    ).toBe(400);
    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { key: '../reboot' })).status).toBe(400);
    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { keyboard: 'a/b' })).status).toBe(400);
    expect(hits).toEqual([
      'GET /api/screenshot',
      'POST /api/remote/left',
      'POST /api/remote/keyboard/backspace',
      'POST /api/remote/text',
      'POST /api/js',
      'POST /api/js',
    ]);
    expect(bodies.at(-2)).toContain('var x=0.25*innerWidth,y=0.5*innerHeight');
    expect(bodies.at(-1)).toContain('Y=0.4*h');

    // A LAN address set in KioskHub wins over the IP the tablet reports (NAT, emulator, port forward).
    await t.heartbeat({ network: { ip_address: '10.0.2.15' } });
    expect((await api('PATCH', `/api/devices/${t.id}`, { lan_address: `127.0.0.1:${port}` })).status).toBe(
      200,
    );
    expect((await api('GET', `/api/devices/${t.id}`)).data.lan_address).toBe(`127.0.0.1:${port}`);
    expect((await api('POST', `/api/devices/${t.id}/lan/remote`, { key: 'back' })).status).toBe(200);
    expect(hits.at(-1)).toBe('POST /api/remote/back');
    expect((await api('PATCH', `/api/devices/${t.id}`, { lan_address: 'http://x/' })).status).toBe(400);
    expect((await api('PATCH', `/api/devices/${t.id}`, { lan_address: 'h:99999' })).status).toBe(400);
    expect((await api('PATCH', `/api/devices/${t.id}`, { lan_address: '' })).status).toBe(200);
    expect((await api('GET', `/api/devices/${t.id}`)).data.lan_address).toBeNull();

    // Open settings goes to the tablet's REST API.
    await t.heartbeat({ network: { ip_address: '127.0.0.1' } });
    const open = await api('POST', '/api/commands', { type: 'open_settings', device_ids: [t.id] });
    expect(open.status).toBe(200);
    await expect.poll(() => hits.at(-1)).toBe('POST /api/open-settings');

    // REST API off: a clear error instead of a hang.
    t.config = { general: { url: 'https://x.test' }, advanced: { restApi: { enabled: false } } };
    await t.heartbeat({ network: { ip_address: '127.0.0.1' } });
    const off = await api('GET', `/api/devices/${t.id}/lan/screenshot`);
    expect(off.status).toBe(409);
    expect(off.data.error).toMatch(/REST API is off/);
    await new Promise<void>((r) => tablet.close(() => r()));
  });

  it('sends a file to a tablet through its agent', async () => {
    const http = await import('node:http');
    let canReceive = true;
    const got: { name?: string; sha?: string; body?: string } = {};
    const agent = http.createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/info') return res.end(JSON.stringify({ can_receive_files: canReceive }));
      let b = '';
      for await (const c of req) b += c;
      got.name = decodeURIComponent(String(req.headers['x-file-name']));
      got.sha = String(req.headers['x-file-sha256']);
      got.body = b;
      res.end(JSON.stringify({ name: got.name }));
    });
    await new Promise<void>((r) => agent.listen(0, '127.0.0.1', r));
    const port = (agent.address() as { port: number }).port;
    const t = new Device();
    await t.enroll(BOOT);
    await t.heartbeat({ network: { ip_address: '10.9.9.9' } });

    const send = async (ids: string) => {
      const fd = new FormData();
      fd.append('device_ids', ids);
      fd.append('file', new Blob(['model-bytes']), 'hey computer.onnx');
      const r = await fetch(`${base}/api/files`, { method: 'POST', headers: { Cookie: cookie }, body: fd });
      return { status: r.status, data: (await r.json()) as any };
    };
    expect((await send(t.id)).data.results[0]).toMatchObject({ ok: false });
    await api('PATCH', `/api/devices/${t.id}`, {
      agent_key: 'abcd-efgh-jklm-npqr',
      agent_address: `127.0.0.1:${port}`,
    });
    const r = await send(t.id);
    expect(r.data.results[0]).toMatchObject({
      ok: true,
      detail: 'Saved in Downloads as hey computer.onnx',
    });
    expect(got).toEqual({
      name: 'hey computer.onnx',
      body: 'model-bytes',
      sha: (await import('node:crypto')).createHash('sha256').update('model-bytes').digest('hex'),
    });
    canReceive = false;
    expect((await send(t.id)).data.results[0].detail).toMatch(/0\.4\.0/);
    expect((await send('')).status).toBe(400);
    await new Promise<void>((r) => agent.close(() => r()));
  });

  it('pairs KioskHub Agent and routes taps, swipes and the live picture through it', async () => {
    const http = await import('node:http');
    const hits: string[] = [];
    const bodies: unknown[] = [];
    const agent = http.createServer(async (req, res) => {
      if (req.headers['x-agent-key'] !== 'ABCDEFGHJKLMNPQR') {
        res.statusCode = 401;
        return res.end('{"error":"Wrong or missing agent code"}');
      }
      let b = '';
      for await (const c of req) b += c;
      hits.push(`${req.method} ${req.url}`);
      if (b) bodies.push(JSON.parse(b));
      if (req.url === '/v1/screenshot') {
        res.setHeader('Content-Type', 'image/jpeg');
        return res.end(Buffer.from('JPEGDATA'));
      }
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/info') return res.end('{"version":"0.1.0","android":"14","can_screenshot":true}');
      if (req.url === '/v1/status') return res.end('{"foreground_app":"com.freekiosk","screen_on":true}');
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => agent.listen(0, '127.0.0.1', r));
    const port = (agent.address() as { port: number }).port;

    const t = new Device();
    await t.enroll(BOOT);
    // FreeKiosk's REST API is off: the agent works on its own.
    t.config = { general: { url: 'https://x.test' }, advanced: { restApi: { enabled: false } } };
    await t.heartbeat({ network: { ip_address: '10.9.9.9' } });

    // Without an agent, agent-only actions say so.
    const no = await api('POST', `/api/devices/${t.id}/lan/remote`, { long_press: { x: 0.5, y: 0.5 } });
    expect(no.status).toBe(409);
    expect(no.data.error).toMatch(/KioskHub Agent/);
    expect((await api('GET', `/api/devices/${t.id}/agent`)).status).toBe(409);

    expect((await api('PATCH', `/api/devices/${t.id}`, { agent_key: 'nope' })).status).toBe(400);
    expect(
      (
        await api('PATCH', `/api/devices/${t.id}`, {
          agent_key: 'abcd-efgh-jklm-npqr',
          agent_address: `127.0.0.1:${port}`,
        })
      ).status,
    ).toBe(200);
    const d = (await api('GET', `/api/devices/${t.id}`)).data;
    expect(d.has_agent).toBe(true);
    expect(d.agent_key_enc).toBeUndefined();
    expect(JSON.stringify(d)).not.toContain('ABCDEFGHJKLMNPQR');

    const rep = await api('GET', `/api/devices/${t.id}/agent`);
    expect(rep.status).toBe(200);
    expect(rep.data.status.foreground_app).toBe('com.freekiosk');

    const img = await fetch(`${base}/api/devices/${t.id}/lan/screenshot`, { headers: { Cookie: cookie } });
    expect(img.status).toBe(200);
    expect(img.headers.get('x-source')).toBe('agent');
    expect(Buffer.from(await img.arrayBuffer()).toString()).toBe('JPEGDATA');

    const remote = (b: unknown) => api('POST', `/api/devices/${t.id}/lan/remote`, b);
    expect((await remote({ tap: { x: 0.1, y: 0.2 } })).status).toBe(200);
    expect((await remote({ long_press: { x: 0.3, y: 0.4 } })).status).toBe(200);
    expect((await remote({ scroll: { x: 0.5, y: 0.8, dx: 0, dy: 0.5 } })).status).toBe(200);
    expect((await remote({ key: 'home' })).status).toBe(200);
    expect((await remote({ global: 'notifications' })).status).toBe(200);
    expect((await remote({ global: 'reboot' })).status).toBe(400);
    expect((await remote({ tap: { x: -1, y: 0 } })).status).toBe(400);
    // Keys the agent has no equivalent for still go to the app (whose REST API is off here).
    expect((await remote({ key: 'up' })).status).toBe(409);

    expect(hits.filter((h) => h.startsWith('POST'))).toEqual([
      'POST /v1/tap',
      'POST /v1/long_press',
      'POST /v1/swipe',
      'POST /v1/global',
      'POST /v1/global',
    ]);
    expect(bodies).toEqual([
      { x: 0.1, y: 0.2 },
      { x: 0.3, y: 0.4 },
      { x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.3, ms: 300 },
      { action: 'home' },
      { action: 'notifications' },
    ]);

    // A wrong code is reported clearly.
    await api('PATCH', `/api/devices/${t.id}`, { agent_key: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ' });
    const bad = await api('GET', `/api/devices/${t.id}/agent`);
    expect(bad.status).toBe(502);
    expect(bad.data.error).toMatch(/refused the code/);

    expect((await api('PATCH', `/api/devices/${t.id}`, { agent_key: '' })).status).toBe(200);
    expect((await api('GET', `/api/devices/${t.id}`)).data.has_agent).toBe(false);
    await new Promise<void>((r) => agent.close(() => r()));
  });

  it('pairs KioskHub Agent from a one-time QR link', async () => {
    const tab = new Device();
    expect((await tab.enroll(BOOT)).status).toBe(200);
    const qr = await api('POST', `/api/devices/${tab.id}/agent/pair-qr`);
    expect(qr.status).toBe(200);
    expect(qr.data.qr_svg).toContain('<svg');
    const link = new URL(qr.data.url);
    expect(link.origin).toBe('https://kiosk.example.test');
    expect(link.pathname).toBe('/api/v1/agent/pair/');
    const t = link.searchParams.get('t')!;
    const pair = (body: unknown) => api('POST', `/api/v1/agent/pair/`, body, { Cookie: '' });

    expect((await pair({ t: 'not-a-real-token-at-all', code: 'ABCD-EFGH-JKLM-NPQR' })).status).toBe(410);
    expect((await pair({ t, code: 'nope' })).status).toBe(400);
    const ok = await pair({ t, code: 'abcd efgh jklm npqr', port: 8091, version: '0.3.0' });
    expect(ok.status).toBe(200);
    expect(ok.data.device).toMatch(/^Acme TestTab /);
    expect((await api('GET', `/api/devices/${tab.id}`)).data.has_agent).toBe(true);
    // One use only.
    expect((await pair({ t, code: 'ABCD-EFGH-JKLM-NPQR' })).status).toBe(410);
    // Only signed-in admins can make a link.
    const anon = await fetch(`${base}/api/devices/${tab.id}/agent/pair-qr`, { method: 'POST' });
    expect(anon.status).toBe(401);
    await api('DELETE', `/api/devices/${tab.id}?now=1`);
  });

  it('offers the uploaded KioskHub Agent for download without signing in', async () => {
    expect((await api('GET', '/api/agent-download')).data.available).toBe(false);
    expect((await fetch(`${base}/api/v1/agent/download/`)).status).toBe(404);
    const form = new FormData();
    form.append('package_name', 'app.kioskhub.agent');
    form.append('version_name', '0.1.0');
    form.append('file', new Blob([Buffer.from('agent apk bytes')]), 'kioskhub-agent.apk');
    const up = await fetch(`${base}/api/apks`, { method: 'POST', headers: { Cookie: cookie }, body: form });
    expect(up.status).toBe(200);
    const info = (await api('GET', '/api/agent-download')).data;
    expect(info.available).toBe(true);
    expect(info.url).toMatch(/\/api\/v1\/agent\/download\/$/);
    expect(info.qr_svg).toContain('<svg');
    const dl = await fetch(`${base}/api/v1/agent/download/`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(Buffer.from(await dl.arrayBuffer()).toString()).toBe('agent apk bytes');
  });

  it('enforces viewer and API-token roles', async () => {
    await api('POST', '/api/users', { email: 'viewer@test', role: 'viewer', password: 'password123' });
    const adminCookie = cookie;
    const login = await api('POST', '/api/auth/login', { email: 'viewer@test', password: 'password123' });
    cookie = (login.res.headers.get('set-cookie') ?? '').split(';')[0];
    expect((await api('GET', '/api/devices')).status).toBe(200);
    expect((await api('POST', '/api/commands', { type: 'reload', all: true })).status).toBe(403);
    expect((await api('POST', '/api/tokens', { name: 'x', role: 'admin' })).status).toBe(403);
    cookie = adminCookie;

    const t = await api('POST', '/api/tokens', { name: 'ci', role: 'admin' });
    expect(t.data.token).toMatch(/^khp_/);
    const saved = cookie;
    cookie = '';
    const viaToken = await api('GET', '/api/devices', undefined, { Authorization: `Bearer ${t.data.token}` });
    expect(viaToken.status).toBe(200);
    expect((await api('GET', '/api/devices', undefined, { Authorization: 'Bearer khp_wrong' })).status).toBe(
      401,
    );
    cookie = saved;
    expect((await api('POST', '/api/auth/login', { email: 'admin@test', password: 'nope' })).status).toBe(
      401,
    );
  });

  it('refuses cross-origin writes from a browser session', async () => {
    const r = await api('POST', '/api/groups', { name: 'csrf' }, { Origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });

  it('tells a removed device to unenroll, then forgets it', async () => {
    await api('DELETE', `/api/devices/${dev.id}`);
    const hb = await dev.heartbeat();
    expect(hb.data.force_unenroll).toBe(true);
    expect((await api('GET', `/api/devices/${dev.id}`)).status).toBe(404);
    expect((await dev.heartbeat()).status).toBe(401);
  });

  it('handles a device leaving by itself', async () => {
    const leaver = new Device();
    await leaver.enroll(BOOT);
    expect(
      (await api('POST', `/api/v1/devices/${leaver.id}/unenroll/`, undefined, leaver.auth())).status,
    ).toBe(200);
    expect((await api('GET', `/api/devices/${leaver.id}`)).status).toBe(404);
  });
});
