import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import mqtt, { type MqttClient } from 'mqtt';
import type { Ctx } from '../context.js';
import { HttpError } from '../context.js';
import { bus } from '../bus.js';
import { BRAND } from '../../shared/brand.js';
import { adbScreenshot } from './adbScreenshot.js';

/**
 * ShellyElevate wall panels, controlled over MQTT (the broker in MQTT_URL).
 *
 * The panel publishes shellyelevatev2/<id>/{status,hello,temp,hum,lux,bri,sleeping,relay_state} and listens on
 * shellyelevatev2/<id>/{wake,sleep,reboot,refresh_webview,bri_set,update,cmd/<action>}. KioskHub does not wait
 * for an answer to a command.
 * Panels are never added by themselves: the ones seen on the broker are listed for an admin to add.
 */
const ROOT = 'shellyelevatev2';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** In low-power mode a panel reports only every 2 minutes, so ask it to report this often. */
const POLL_MS = 30_000;

export type Patch = { group: 'system' | 'display' | 'sensors'; values: Record<string, unknown> };

/** Turn one published value into a telemetry patch, or null when it says nothing we keep. */
export function parseShellyState(suffix: string, payload: string): Patch | null {
  const num = () => (payload.trim() !== '' && Number.isFinite(Number(payload)) ? Number(payload) : null);
  const sensor = (key: string): Patch | null => {
    const v = num();
    return v === null ? null : { group: 'sensors', values: { [key]: v } };
  };
  switch (suffix) {
    case 'temp':
      return sensor('temperature_c');
    case 'hum':
      return sensor('humidity');
    case 'lux':
      return sensor('lux');
    case 'bri': {
      const v = num();
      return v === null ? null : { group: 'display', values: { brightness: Math.round((v / 255) * 100) } };
    }
    case 'sleeping':
      return { group: 'display', values: { screen_on: payload !== 'ON' } };
    case 'relay_state':
      return { group: 'sensors', values: { relay: payload === 'ON' } };
    case 'hello':
      try {
        const j = JSON.parse(payload);
        return {
          group: 'system',
          values: {
            manufacturer: 'Shelly',
            model: String(j.modelName ?? 'Wall Display').slice(0, 100),
            app_version: String(j.version ?? '').slice(0, 50),
          },
        };
      } catch {
        return null;
      }
    default:
      return null;
  }
}

/** The topic suffix and payload for a dashboard command, or null when a panel cannot do it. */
export function shellyCommand(type: string, params: Record<string, unknown>): [string, string] | null {
  switch (type) {
    case 'wake':
    case 'screen_on':
    case 'screensaver_off':
      return ['wake', ''];
    case 'screen_off':
    case 'screensaver_on':
      return ['sleep', ''];
    case 'reload':
      return ['refresh_webview', ''];
    case 'reboot':
      return ['reboot', ''];
    case 'set_brightness':
      return ['bri_set', String(Math.round((Number(params.value) / 100) * 255))];
    // The panel's general command topic: cmd/<action> with a JSON body (ShellyElevate 3.x).
    case 'set_url':
      // Only shows the page: a reload goes back to the dashboard set on the panel.
      return /^https?:\/\//i.test(String(params.url))
        ? ['cmd/webview.navigate', JSON.stringify({ url: params.url })]
        : null;
    case 'toast':
      return ['cmd/ui.notify', JSON.stringify({ message: params.message, level: 'alert' })];
    case 'set_volume':
      return ['cmd/media.volume', JSON.stringify({ volume: Number(params.value) / 100 })];
    case 'play_sound':
      return ['cmd/media.play', JSON.stringify({ url: params.url, channel: 'announce' })];
    case 'audio_stop':
      return ['cmd/media.stop', ''];
    default:
      return null;
  }
}

/** Fetch a panel's screen over ADB and keep it like a tablet's screenshot (it becomes the card's cover). */
export async function capturePanel(ctx: Ctx, deviceId: string): Promise<void> {
  const d = (
    await ctx.db.query("SELECT lan_address FROM devices WHERE id = $1 AND kind = 'shelly'", [deviceId])
  ).rows[0];
  if (!d?.lan_address) throw new Error('Enter the panel’s IP address first');
  const png = await adbScreenshot(d.lan_address);
  const dir = path.join(ctx.cfg.dataDir, 'screenshots', deviceId);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.png`);
  await fsp.writeFile(file, png);
  await ctx.db.query(
    'INSERT INTO screenshots(device_id, captured_at, path, size) VALUES ($1, now(), $2, $3)',
    [deviceId, file, png.length],
  );
  const old = await ctx.db.query(
    `DELETE FROM screenshots WHERE device_id = $1 AND id NOT IN
       (SELECT id FROM screenshots WHERE device_id = $1 ORDER BY received_at DESC, id DESC LIMIT $2)
     RETURNING path`,
    [deviceId, ctx.cfg.screenshotsKeep],
  );
  for (const r of old.rows) await fsp.rm(r.path, { force: true });
  bus.publish({ type: 'screenshot', deviceId });
}

export class ShellyElevate {
  private client: MqttClient | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Panels seen on the broker since start-up (id -> what they said), whether added or not. */
  private seen = new Map<string, { online: boolean; model?: string; version?: string }>();

  constructor(private ctx: Ctx) {}

  get connected() {
    return this.client?.connected ?? false;
  }

  start() {
    const m = this.ctx.cfg.mqtt;
    if (!m.url) return;
    this.client = mqtt.connect(m.url, {
      username: m.username,
      password: m.password,
      clientId: `${BRAND.slug}-shelly-${crypto.randomBytes(4).toString('hex')}`,
      reconnectPeriod: 5000,
    });
    this.client.on('connect', () => this.client!.subscribe(`${ROOT}/+/+`));
    this.client.on('error', (e) => this.ctx.log.warn({ err: e.message }, 'MQTT (ShellyElevate) error'));
    this.client.on('message', (topic, payload, packet) => {
      void this.handle(topic, payload.toString(), packet.retain).catch((e) =>
        this.ctx.log.warn({ err: (e as Error).message }, 'ShellyElevate message failed'),
      );
    });
    this.timer = setInterval(() => void this.poll().catch(() => {}), POLL_MS);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.client?.endAsync().catch(() => {});
  }

  /** Panels on the broker that have not been added yet. */
  async found() {
    const { rows } = await this.ctx.db.query("SELECT external_id FROM devices WHERE kind = 'shelly'");
    const added = new Set(rows.map((r) => r.external_id));
    return [...this.seen]
      .filter(([id, p]) => p.online && !added.has(id))
      .map(([id, p]) => ({ external_id: id, model: p.model ?? null, version: p.version ?? null }));
  }

  /** Ask a panel to publish its state again. */
  refresh(externalId: string) {
    if (this.connected) this.client!.publish(`${ROOT}/${externalId}/update`, '', { qos: 1 });
  }

  async send(externalId: string, type: string, params: Record<string, unknown>) {
    const cmd = shellyCommand(type, params);
    if (!cmd) throw new HttpError(400, 'ShellyElevate panels cannot do that');
    if (!this.connected) throw new Error('KioskHub is not connected to the MQTT broker');
    // Never retained: ShellyElevate ignores retained commands.
    await this.client!.publishAsync(`${ROOT}/${externalId}/${cmd[0]}`, cmd[1], { qos: 1 });
  }

  private async poll() {
    const { rows } = await this.ctx.db.query("SELECT external_id FROM devices WHERE kind = 'shelly'");
    for (const r of rows) this.refresh(r.external_id);
  }

  async handle(topic: string, payload: string, retained: boolean) {
    const [root, id, suffix, ...rest] = topic.split('/');
    if (root !== ROOT || rest.length || !suffix || !ID_RE.test(id) || payload.length > 4000) return;
    const patch = parseShellyState(suffix, payload);
    if (suffix !== 'status' && !patch) return;

    const p = this.seen.get(id) ?? { online: false };
    if (suffix === 'status') p.online = payload === 'online';
    else if (!retained) p.online = true;
    if (patch?.group === 'system') {
      p.model = patch.values.model as string;
      p.version = patch.values.app_version as string;
    }
    if (this.seen.has(id) || this.seen.size < 200) this.seen.set(id, p);

    // Retained messages are old news: keep the value but do not count it as the panel being alive.
    const alive = !retained && !(suffix === 'status' && payload !== 'online');
    const sets: string[] = [];
    const vals: unknown[] = [id];
    if (patch) {
      vals.push(patch.values);
      sets.push(
        `telemetry = telemetry || jsonb_build_object('${patch.group}',
           COALESCE(telemetry->'${patch.group}', '{}'::jsonb) || $${vals.length}::jsonb)`,
      );
    }
    if (alive) sets.push('last_seen_at = now()');
    if (!sets.length) return;
    const { rows } = await this.ctx.db.query(
      `UPDATE devices SET ${sets.join(', ')} WHERE kind = 'shelly' AND external_id = $1 RETURNING id`,
      vals,
    );
    if (rows[0]) bus.publish({ type: 'device', id: rows[0].id });
  }
}
