import crypto from 'node:crypto';
import type { Ctx } from '../context.js';
import { HttpError, logActivity } from '../context.js';
import { bus } from '../bus.js';
import { COMMAND_BY_TYPE, type CommandDef } from '../../shared/commands.js';
import { CONFIG_PATHS, setPath, type Json } from '../configMerge.js';
import { bumpDesired } from './deviceConfig.js';
import { runLanCommand } from './lanBridge.js';
import { capturePanel, shellyCommand } from './shellyElevate.js';

export interface CreateOpts {
  source?: 'user' | 'schedule' | 'api' | 'mqtt' | 'system';
  actor?: string | null;
}

export interface CreatedCommand {
  id: string;
  device_id: string;
  type: string;
  status: string;
}

/** Validate params against the command definition. Returns the cleaned params. */
export function validateParams(def: CommandDef, raw: unknown): Json {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Json;
  const out: Json = {};
  for (const p of def.params ?? []) {
    let v = input[p.name];
    if (v === undefined || v === null || v === '') {
      if (p.required) throw new HttpError(400, `Missing parameter: ${p.label}`);
      continue;
    }
    if (p.kind === 'number' || p.kind === 'apk') {
      v = Number(v);
      if (!Number.isFinite(v)) throw new HttpError(400, `${p.label} must be a number`);
      if (p.min !== undefined && (v as number) < p.min)
        throw new HttpError(400, `${p.label} must be >= ${p.min}`);
      if (p.max !== undefined && (v as number) > p.max)
        throw new HttpError(400, `${p.label} must be <= ${p.max}`);
    } else {
      v = String(v);
      if ((v as string).length > 20000) throw new HttpError(400, `${p.label} is too long`);
      if (p.kind === 'url' && !/^(https?|file):\/\//i.test(v as string)) {
        throw new HttpError(400, `${p.label} must start with http://, https:// or file://`);
      }
    }
    out[p.name] = v;
  }
  if (def.type === 'set_pin' && !/^\d{4,6}$/.test(String(out.pin))) {
    throw new HttpError(400, 'PIN must be 4 to 6 digits');
  }
  return out;
}

function redact(def: CommandDef, params: Json): Json {
  const copy = { ...params };
  for (const k of def.secretParams ?? []) if (k in copy) copy[k] = '***';
  return copy;
}

/** Overrides change for a config-channel command, or null when there is none. */
function overridePatch(type: string, params: Json): [string, unknown] | null {
  switch (type) {
    case 'set_url':
      return [CONFIG_PATHS.url, params.url];
    case 'set_brightness':
      return [CONFIG_PATHS.brightness, Math.round(Number(params.value)) / 100];
    case 'kiosk_lock':
      return [CONFIG_PATHS.kioskEnabled, true];
    case 'kiosk_unlock':
      return [CONFIG_PATHS.kioskEnabled, false];
    default:
      return null;
  }
}

export async function createCommands(
  ctx: Ctx,
  deviceIds: string[],
  type: string,
  rawParams: unknown,
  opts: CreateOpts = {},
): Promise<CreatedCommand[]> {
  const def = COMMAND_BY_TYPE[type];
  if (!def) throw new HttpError(400, `Unknown command: ${type}`);
  const params = validateParams(def, rawParams);
  let ids = [...new Set(deviceIds)];
  if (ids.length === 0) throw new HttpError(400, 'No target devices');

  const exists = await ctx.db.query(
    'SELECT id, kind, external_id, lan_address FROM devices WHERE id = ANY($1::uuid[])',
    [ids],
  );
  if (exists.rowCount !== ids.length) throw new HttpError(404, 'Device not found');
  // ShellyElevate panels take some commands over MQTT; a fleet-wide command skips them otherwise.
  const shelly = new Map<string, string>(
    exists.rows.filter((r) => r.kind === 'shelly').map((r) => [r.id, r.external_id]),
  );
  // Screenshots come over ADB instead, so they need the panel's address.
  const unable = (r: { id: string; lan_address: string | null }) =>
    type === 'screenshot' ? !r.lan_address : !shellyCommand(type, params);
  const skip = new Set(exists.rows.filter((r) => shelly.has(r.id) && unable(r)).map((r) => r.id));
  ids = ids.filter((i) => !skip.has(i));
  if (ids.length === 0) throw new HttpError(400, `ShellyElevate panels cannot do "${def.label}"`);

  if (def.channel === 'update') {
    const apk = await ctx.db.query('SELECT id FROM apks WHERE id = $1', [params.apk_id]);
    if (!apk.rowCount) throw new HttpError(404, 'APK not found');
  }

  const batchId = ids.length > 1 ? crypto.randomUUID() : null;
  const ttl = `${ctx.cfg.commandTtlMinutes} minutes`;
  const created: CreatedCommand[] = [];
  const client = await ctx.db.connect();
  try {
    await client.query('BEGIN');
    let targets = new Map<string, number>();
    const tablets = ids.filter((i) => !shelly.has(i));
    if (def.channel === 'config') {
      const patch = overridePatch(type, params);
      if (patch) {
        const { rows } = await client.query('SELECT id, overrides FROM devices WHERE id = ANY($1::uuid[])', [
          tablets,
        ]);
        for (const r of rows) {
          const ov = setPath(r.overrides ?? {}, patch[0], patch[1]);
          await client.query('UPDATE devices SET overrides = $2 WHERE id = $1', [r.id, ov]);
        }
      }
      if (type === 'set_pin') {
        await client.query('UPDATE devices SET desired_pin_enc = $2 WHERE id = ANY($1::uuid[])', [
          tablets,
          ctx.box.encrypt(String(params.pin)),
        ]);
      }
      targets = await bumpDesired(client, tablets);
    }
    // Secrets are kept until the device has fetched the command (see protocol GET commands),
    // except config-channel secrets, which live encrypted on the device row instead.
    const stored = def.channel === 'config' ? redact(def, params) : params;
    for (const deviceId of ids) {
      const id = crypto.randomUUID();
      await client.query(
        `INSERT INTO commands(id, device_id, type, params, channel, status, apk_id, target_version, batch_id,
                              source, created_by, expires_at)
         VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,$10, now() + $11::interval)`,
        [
          id,
          deviceId,
          type,
          stored,
          shelly.has(deviceId) ? 'lan' : def.channel, // sent by the server, right away
          def.channel === 'update' ? params.apk_id : null,
          targets.get(deviceId) ?? null,
          batchId,
          opts.source ?? 'user',
          opts.actor ?? null,
          ttl,
        ],
      );
      created.push({ id, device_id: deviceId, type, status: 'pending' });
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  for (const c of created) {
    bus.publish({ type: 'command', id: c.id, deviceId: c.device_id });
    if (def.channel === 'config') bus.publish({ type: 'device', id: c.device_id });
  }
  const who = opts.actor ? ` by ${opts.actor}` : '';
  await logActivity(
    ctx,
    'command',
    `${def.label} sent to ${ids.length} device${ids.length > 1 ? 's' : ''}${who}`,
    {
      deviceId: ids.length === 1 ? ids[0] : null,
      actor: opts.actor,
      data: { type, params: redact(def, params) },
    },
  );

  for (const c of created) {
    const externalId = shelly.get(c.device_id);
    if (!externalId) continue;
    const run =
      type === 'screenshot'
        ? capturePanel(ctx, c.device_id)
        : (ctx.shelly?.send(externalId, type, params) ?? Promise.reject(new Error('MQTT is not set up')));
    void run
      .then(() =>
        completeCommand(ctx, c.id, 'success', { sent_over: type === 'screenshot' ? 'adb' : 'mqtt' }, null),
      )
      .catch((e) => completeCommand(ctx, c.id, 'error', null, (e as Error).message));
  }

  if (def.channel === 'lan') {
    // Run now; the dashboard follows the outcome through the command record.
    for (const c of created.filter((c) => !shelly.has(c.device_id))) {
      void runLanCommand(ctx, c.id, c.device_id, type, params).catch((e) =>
        ctx.log.warn({ err: (e as Error).message }, 'lan command failed'),
      );
    }
  }
  return created;
}

/** Mark a command finished and notify listeners. */
export async function completeCommand(
  ctx: Ctx,
  id: string,
  status: 'success' | 'error' | 'expired' | 'cancelled',
  result: unknown,
  errorMessage: string | null,
): Promise<void> {
  const { rows } = await ctx.db.query(
    `UPDATE commands SET status = $2, result = $3, error_message = $4, completed_at = now()
      WHERE id = $1 RETURNING device_id`,
    [id, status, result === undefined ? null : JSON.stringify(result), errorMessage],
  );
  if (rows[0]) bus.publish({ type: 'command', id, deviceId: rows[0].device_id });
}

/** Mark pending/sent commands past their expiry. Returns the number expired. */
export async function expireCommands(ctx: Ctx): Promise<number> {
  const { rows } = await ctx.db.query(
    `UPDATE commands SET status = 'expired', completed_at = now(), error_message = 'Device did not pick it up in time'
      WHERE status IN ('pending', 'sent') AND expires_at < now() RETURNING id, device_id`,
  );
  for (const r of rows) bus.publish({ type: 'command', id: r.id, deviceId: r.device_id });
  return rows.length;
}
