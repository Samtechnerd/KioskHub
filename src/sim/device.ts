import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { PNG } from 'pngjs';
import { drawText, fillRect, type RGB } from './font.js';

/**
 * One fake tablet speaking the FreeKiosk app's cloud protocol, as implemented in the app's
 * CloudSyncService / CloudCommandService. Used for demos, development and end-to-end tests.
 */

export interface Profile {
  manufacturer: string;
  model: string;
  android: string;
  deviceOwner: boolean;
  hasBattery: boolean;
  /** Goes offline for a while now and then, and runs its battery down. */
  flaky?: boolean;
  url: string;
}

export const PROFILES: Profile[] = [
  {
    manufacturer: 'Samsung',
    model: 'SM-X200',
    android: '14',
    deviceOwner: true,
    hasBattery: true,
    url: 'https://example.com/lobby',
  },
  {
    manufacturer: 'Lenovo',
    model: 'TB-X606F',
    android: '11',
    deviceOwner: true,
    hasBattery: true,
    url: 'https://example.com/menu',
  },
  {
    manufacturer: 'Amazon',
    model: 'KFTRWI',
    android: '11',
    deviceOwner: false,
    hasBattery: true,
    url: 'https://example.com/checkin',
  },
  {
    manufacturer: 'Xiaomi',
    model: 'Redmi Pad SE',
    android: '13',
    deviceOwner: true,
    hasBattery: true,
    flaky: true,
    url: 'https://example.com/hall',
  },
  {
    manufacturer: 'Rockchip',
    model: 'RK3568 Box',
    android: '12',
    deviceOwner: true,
    hasBattery: false,
    url: 'https://example.com/signage',
  },
];

export interface SimOptions {
  index: number;
  serverUrl: string;
  enrollToken: string;
  stateDir: string;
  heartbeatMs: number;
  appVersion: string;
  lanPort: number;
  lanHost: string;
  log: (msg: string) => void;
}

interface Creds {
  deviceId: string;
  apiKey: string;
}

type Json = Record<string, any>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
function merge(base: Json, over: Json): Json {
  const out: Json = { ...base };
  for (const k of Object.keys(over))
    out[k] = isObj(base[k]) && isObj(over[k]) ? merge(base[k], over[k]) : over[k];
  return out;
}

export class SimDevice {
  readonly p: Profile;
  private creds: Creds | null = null;
  private stateFile: string;
  private timer: NodeJS.Timeout | null = null;
  private authFailures = 0;
  private offlineUntil = 0;
  private bootAt = Date.now() - Math.floor(Math.random() * 5 * 86400_000);
  private s = {
    battery: 40 + Math.floor(Math.random() * 60),
    charging: Math.random() < 0.5,
    wifi: -45 - Math.floor(Math.random() * 30),
    screenOn: true,
    screensaver: false,
    storageMb: 6000 + Math.floor(Math.random() * 20000),
    volume: 60,
    lastToast: '',
    reloads: 0,
    /** Live-view remote: which tile has focus, and text typed into the page. */
    focus: 0,
    typed: '',
  };
  private config: Json;
  private configVersion = 0;
  private restKey = crypto.randomBytes(12).toString('hex');
  private installed: string[] = [];

  constructor(private o: SimOptions) {
    this.p = PROFILES[o.index % PROFILES.length];
    this.stateFile = path.join(o.stateDir, `sim-device-${o.index}.json`);
    this.config = {
      general: {
        displayMode: 'webview',
        url: this.p.url,
        autoReload: true,
        urlRotation: { enabled: false, list: [], interval: 30 },
      },
      display: {
        brightnessManagement: true,
        defaultBrightness: 0.7,
        screenOrientation: 'auto',
        statusBar: { enabled: false },
      },
      security: { kioskEnabled: true, allowPowerButton: true, returnMode: 'tap_anywhere', returnTapCount: 5 },
      advanced: {
        restApi: { enabled: true, port: o.lanPort, allowControl: true },
        mqtt: { enabled: false, brokerUrl: '', port: 1883 },
      },
    };
    if (this.p.flaky) {
      this.s.battery = 24;
      this.s.charging = false;
    }
  }

  get label() {
    return `[sim ${this.o.index} ${this.p.manufacturer} ${this.p.model}]`;
  }

  async start() {
    await this.loadState();
    this.startLanServer();
    const jitter = Math.floor(Math.random() * 3000);
    setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => void this.tick(), this.o.heartbeatMs);
    }, jitter);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async loadState() {
    try {
      const j = JSON.parse(await fs.readFile(this.stateFile, 'utf8'));
      if (j.deviceId && j.apiKey) this.creds = { deviceId: j.deviceId, apiKey: j.apiKey };
      if (isObj(j.config)) this.config = j.config;
      if (typeof j.configVersion === 'number') this.configVersion = j.configVersion;
      if (typeof j.restKey === 'string') this.restKey = j.restKey;
    } catch {
      /* fresh device */
    }
  }

  private async saveState() {
    await fs.mkdir(this.o.stateDir, { recursive: true });
    await fs.writeFile(
      this.stateFile,
      JSON.stringify({
        ...this.creds,
        config: this.config,
        configVersion: this.configVersion,
        restKey: this.restKey,
      }),
    );
  }

  private headers(json = true): Record<string, string> {
    return {
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      Authorization: `Bearer ${this.creds?.apiKey}`,
    };
  }

  private url(p: string) {
    return `${this.o.serverUrl.replace(/\/$/, '')}${p}`;
  }

  // ── Enrollment ───────────────────────────────────────────────────────────────
  async enroll(): Promise<boolean> {
    const res = await fetch(this.url('/api/v1/devices/enroll/'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: this.o.enrollToken,
        device_info: {
          model: this.p.model,
          manufacturer: this.p.manufacturer,
          android_version: this.p.android,
          app_version: this.o.appVersion,
          serial_number: '',
          capabilities: this.capabilities(),
          form_factor: this.p.hasBattery ? 'tablet' : 'tv',
          android_id: crypto.createHash('md5').update(`sim-${this.o.index}`).digest('hex').slice(0, 16),
        },
      }),
    });
    const data = (await res.json().catch(() => ({}))) as Json;
    if (!res.ok) {
      this.o.log(`${this.label} enrollment refused: ${data.error ?? res.status}`);
      return false;
    }
    this.creds = { deviceId: data.device_id, apiKey: data.api_key };
    this.configVersion = 0;
    await this.saveState();
    this.o.log(`${this.label} enrolled as ${data.device_id} in "${data.organization_name}"`);
    return true;
  }

  private capabilities() {
    const c = ['brightness', 'volume', 'screen', 'reload', 'screenshot', 'audio', 'tts', 'toast', 'url'];
    if (this.p.deviceOwner) c.push('device_owner', 'reboot', 'silent_install', 'screen_off_lock');
    return c;
  }

  // ── Heartbeat loop ───────────────────────────────────────────────────────────
  private async tick() {
    try {
      this.simulateWorld();
      if (Date.now() < this.offlineUntil) return;
      if (!this.creds && !(await this.enroll())) return;
      await this.heartbeat();
    } catch (e) {
      this.o.log(`${this.label} error: ${(e as Error).message}`);
    }
  }

  private simulateWorld() {
    const s = this.s;
    if (this.p.hasBattery) {
      if (s.charging) s.battery = Math.min(100, s.battery + 1);
      else if (Math.random() < (this.p.flaky ? 0.6 : 0.25)) s.battery = Math.max(1, s.battery - 1);
      if (!this.p.flaky) {
        if (s.battery >= 98) s.charging = false;
        if (s.battery <= 25) s.charging = true;
      } else if (s.battery <= 8) s.charging = true;
      else if (s.battery >= 30 && s.charging) s.charging = false;
    }
    s.wifi = Math.max(-90, Math.min(-35, s.wifi + Math.round((Math.random() - 0.5) * 6)));
    if (Math.random() < 0.05) s.storageMb = Math.max(200, s.storageMb - Math.floor(Math.random() * 50));
    // The flaky one drops off for ~3 minutes roughly every 25 minutes.
    if (
      this.p.flaky &&
      Date.now() > this.offlineUntil &&
      Math.random() < this.o.heartbeatMs / (25 * 60_000)
    ) {
      this.offlineUntil = Date.now() + 3 * 60_000;
      this.o.log(`${this.label} dropping off the network for 3 minutes`);
    }
  }

  telemetry(): Json {
    const s = this.s;
    return {
      ...(this.p.hasBattery ? { battery: { level: s.battery, charging: s.charging } } : {}),
      network: {
        wifi_ssid: this.p.hasBattery ? 'Venue-WiFi' : null,
        wifi_signal_dbm: this.p.hasBattery ? s.wifi : null,
        ethernet_connected: !this.p.hasBattery,
        ip_address: this.o.lanHost,
        cellular_connected: false,
        cellular_carrier: null,
        cellular_network_type: null,
        cellular_signal_dbm: null,
        airplane_mode: false,
      },
      display: { screen_on: s.screenOn, brightness: Number(this.config.display?.defaultBrightness ?? 0.7) },
      app: {
        current_url: this.config.general?.url ?? '',
        kiosk_mode: !!this.config.security?.kioskEnabled,
        device_owner: this.p.deviceOwner,
        capabilities: this.capabilities(),
      },
      system: {
        app_version: this.o.appVersion,
        model: this.p.model,
        manufacturer: this.p.manufacturer,
        android_version: this.p.android,
        android_id: crypto.createHash('md5').update(`sim-${this.o.index}`).digest('hex').slice(0, 16),
        form_factor: this.p.hasBattery ? 'tablet' : 'tv',
        free_storage_mb: s.storageMb,
        free_memory_mb: 800 + Math.floor(Math.random() * 600),
        uptime_seconds: Math.floor((Date.now() - this.bootAt) / 1000),
        timezone: 'Europe/London',
      },
    };
  }

  async heartbeat() {
    const res = await fetch(this.url(`/api/v1/devices/${this.creds!.deviceId}/heartbeat/`), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        ...this.telemetry(),
        config: this.config,
        config_version: this.configVersion,
        config_updated_at: new Date().toISOString(),
        sensitive_config: {
          pin: null,
          mqttPassword: '',
          restApiKey: this.restKey,
          httpBasicAuthPassword: '',
        },
      }),
    });
    if (res.status === 401 || res.status === 403) {
      // The real app waits 30 minutes; the simulator re-enrolls quickly to stay useful.
      if (++this.authFailures >= 3) {
        this.o.log(`${this.label} refused ${this.authFailures} times: re-enrolling`);
        this.creds = null;
        this.authFailures = 0;
      }
      return;
    }
    if (!res.ok) return;
    this.authFailures = 0;
    const data = (await res.json()) as Json;
    if (data.force_unenroll) {
      this.o.log(`${this.label} unenrolled by the server; will enroll again`);
      this.creds = null;
      this.configVersion = 0;
      await this.saveState();
      return;
    }
    if (data.sync_action === 'apply' && isObj(data.config)) {
      this.config = merge(this.config, data.config);
      this.configVersion = data.config_version;
      if (data.sensitive_config?.pin) this.o.log(`${this.label} PIN updated`);
      this.o.log(`${this.label} applied config v${this.configVersion} (url=${this.config.general?.url})`);
      await this.saveState();
    } else if (typeof data.config_version === 'number' && data.config_version > this.configVersion) {
      this.configVersion = data.config_version;
    }
    if (data.pending_commands > 0) await this.poll();
  }

  // ── Commands ─────────────────────────────────────────────────────────────────
  private async poll() {
    const u = await fetch(this.url(`/api/v1/devices/${this.creds!.deviceId}/updates/`), {
      headers: this.headers(false),
    });
    if (u.ok) {
      for (const up of (await u.json()) as Json[]) await this.install(up);
    }
    const c = await fetch(this.url(`/api/v1/devices/${this.creds!.deviceId}/commands/`), {
      headers: this.headers(false),
    });
    if (!c.ok) return;
    const { commands } = (await c.json()) as { commands: Json[] };
    for (const cmd of commands) {
      const outcome = await this.run(cmd);
      await this.report(cmd.id, outcome);
    }
  }

  private async report(id: string, o: { ok: boolean; result?: unknown; error?: string }) {
    await fetch(this.url(`/api/v1/commands/${id}/result/`), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        status: o.ok ? 'success' : 'error',
        result: o.result ?? null,
        error_message: o.ok ? '' : o.error,
      }),
    });
  }

  private async run(cmd: Json): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const s = this.s;
    const p = cmd.params ?? {};
    this.o.log(`${this.label} command ${cmd.type}`);
    switch (cmd.type) {
      case 'screen_on':
      case 'wake':
        s.screenOn = true;
        s.screensaver = false;
        return { ok: true, result: { executed: true } };
      case 'screen_off':
        if (!this.p.deviceOwner) return { ok: false, error: 'Screen off requires Device Owner mode' };
        s.screenOn = false;
        return { ok: true, result: { executed: true } };
      case 'screensaver_on':
        s.screensaver = true;
        return { ok: true };
      case 'screensaver_off':
        s.screensaver = false;
        return { ok: true };
      case 'reload':
        s.reloads++;
        return { ok: true };
      case 'clear_cache':
        return { ok: true };
      case 'toast':
        s.lastToast = String(p.message ?? '');
        return { ok: true };
      case 'speak':
      case 'play_sound':
      case 'audio_stop':
        return { ok: true };
      case 'execute_js':
        return { ok: true, result: { executed: true } };
      case 'launch_app':
        return { ok: true, result: { launched: p.package_name } };
      case 'add_wifi_network':
        return { ok: true, result: { saved: true, ssid: p.ssid, secured: !!p.password } };
      case 'reboot':
        if (!this.p.deviceOwner) return { ok: false, error: 'Reboot requires Device Owner mode' };
        this.bootAt = Date.now();
        this.offlineUntil = Date.now() + 20_000;
        return { ok: true, result: { restarted: true } };
      case 'screenshot':
        return this.uploadScreenshot();
      default:
        return { ok: false, error: `Unsupported command type: ${cmd.type}` };
    }
  }

  private async install(up: Json) {
    let outcome: { ok: boolean; result?: unknown; error?: string };
    if (!this.p.deviceOwner) {
      outcome = { ok: false, error: 'Silent install requires Device Owner mode' };
    } else {
      // The real app refuses non-HTTPS URLs; the simulator rewrites the host to reach the server.
      const u = new URL(up.download_url);
      const local = new URL(this.o.serverUrl);
      u.protocol = local.protocol;
      u.host = local.host;
      const res = await fetch(u, { headers: this.headers(false) });
      if (!res.ok) outcome = { ok: false, error: `Download failed: HTTP ${res.status}` };
      else {
        const bytes = (await res.arrayBuffer()).byteLength;
        this.installed.push(`${up.package_name}@${up.version_name}`);
        outcome = {
          ok: true,
          result: {
            installed_package: up.package_name ?? '',
            version: up.version_name ?? '',
            install_status: 'success',
            bytes,
          },
        };
      }
    }
    this.o.log(`${this.label} install ${up.package_name}: ${outcome.ok ? 'ok' : outcome.error}`);
    await this.report(up.command_id, outcome);
  }

  renderScreenshot(): Buffer {
    const W = 640;
    const H = 400;
    const png = new PNG({ width: W, height: H });
    const url: string = this.config.general?.url ?? '';
    const h = crypto.createHash('md5').update(url).digest();
    const accent: RGB = [60 + (h[0] % 140), 60 + (h[1] % 140), 60 + (h[2] % 140)];
    const dim = this.s.screenOn ? 1 : 0.15;
    const sc = (c: RGB): RGB => [Math.round(c[0] * dim), Math.round(c[1] * dim), Math.round(c[2] * dim)];
    fillRect(png.data, W, 0, 0, W, H, sc([245, 246, 248]));
    fillRect(png.data, W, 0, 0, W, 56, sc(accent));
    drawText(png.data, W, url.replace(/^https?:\/\//, '').slice(0, 32), 16, 18, 3, sc([255, 255, 255]));
    const ring = sc([30, 30, 30]);
    fillRect(png.data, W, 12 + this.s.focus * 208, 76, 200, 158, ring);
    for (let i = 0; i < 3; i++) {
      fillRect(
        png.data,
        W,
        16 + i * 208,
        80,
        192,
        150,
        sc([accent[0] / 2 + 110, accent[1] / 2 + 110, accent[2] / 2 + 110] as RGB),
      );
    }
    const t = new Date();
    const clock = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    drawText(png.data, W, clock, 16, 250, 6, sc([40, 44, 52]));
    drawText(
      png.data,
      W,
      `${this.p.manufacturer} ${this.p.model}`.slice(0, 40),
      16,
      310,
      2,
      sc([90, 96, 110]),
    );
    if (this.s.typed) {
      drawText(png.data, W, `> ${this.s.typed.slice(-30)}_`, 340, 262, 2, sc([40, 44, 52]));
    }
    if (this.s.lastToast) {
      fillRect(png.data, W, 16, 340, W - 32, 40, sc([40, 44, 52]));
      drawText(png.data, W, this.s.lastToast.slice(0, 48), 28, 352, 2, sc([255, 255, 255]));
    }
    return PNG.sync.write(png);
  }

  private async uploadScreenshot(): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const form = new FormData();
    form.append(
      'image',
      new Blob([new Uint8Array(this.renderScreenshot())], { type: 'image/png' }),
      'screenshot.png',
    );
    form.append('captured_at', new Date().toISOString());
    const res = await fetch(this.url(`/api/v1/devices/${this.creds!.deviceId}/screenshot/`), {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.creds!.apiKey}` },
      body: form,
    });
    if (!res.ok) return { ok: false, error: `Screenshot upload failed: HTTP ${res.status}` };
    return { ok: true, result: { uploaded: true } };
  }

  // ── A tiny copy of the app's local REST API (for the LAN bridge) ─────────────
  private startLanServer() {
    const server = http.createServer((req, res) => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.headers['x-api-key'] !== this.restKey)
        return send(401, { success: false, error: 'Unauthorized' });
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/api/volume' && req.method === 'POST') {
          const v = Number(JSON.parse(body || '{}').value);
          if (!Number.isFinite(v)) return send(400, { success: false, error: 'Missing volume value' });
          this.s.volume = Math.max(0, Math.min(100, v));
          this.o.log(`${this.label} volume set to ${this.s.volume} over the LAN API`);
          return send(200, { success: true, data: { executed: true, value: this.s.volume } });
        }
        if (req.url === '/api/open-settings') {
          this.o.log(`${this.label} settings PIN screen opened over the LAN API`);
          return send(200, { success: true, data: { executed: true } });
        }
        if (req.url === '/api/screenshot' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
          return res.end(this.renderScreenshot());
        }
        const remote = /^\/api\/remote\/(?:keyboard\/)?([a-z0-9]+)$/.exec(req.url ?? '');
        if (req.url === '/api/remote/text' && req.method === 'POST') {
          const text = String(JSON.parse(body || '{}').text ?? '');
          if (!text) return send(400, { success: false, error: 'Missing text' });
          this.s.typed += text;
          return send(200, { success: true, data: { executed: true, command: 'text' } });
        }
        if (remote) {
          const k = remote[1];
          if (k === 'left') this.s.focus = Math.max(0, this.s.focus - 1);
          else if (k === 'right') this.s.focus = Math.min(2, this.s.focus + 1);
          else if (k === 'select' || k === 'enter') this.s.lastToast = `Opened tile ${this.s.focus + 1}`;
          else if (k === 'back' || k === 'escape') this.s.lastToast = '';
          else if (k === 'backspace') this.s.typed = this.s.typed.slice(0, -1);
          else if (k === 'home') {
            this.s.focus = 0;
            this.s.typed = '';
            this.s.lastToast = '';
          }
          return send(200, { success: true, data: { executed: true, command: k } });
        }
        if (req.url === '/api/volume')
          return send(200, { success: true, data: { level: this.s.volume, maxLevel: 100 } });
        if (req.url === '/api/status') {
          return send(200, {
            success: true,
            data: { volume: this.s.volume, screenOn: this.s.screenOn, ...this.telemetry() },
          });
        }
        send(404, { success: false, error: 'Not found' });
      });
    });
    server.on('error', (e) => this.o.log(`${this.label} LAN API not started: ${e.message}`));
    server.listen(this.o.lanPort, '0.0.0.0');
  }
}
