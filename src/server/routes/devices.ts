import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { HttpError, logActivity } from '../context.js';
import { bus } from '../bus.js';
import { randomToken } from '../crypto.js';
import { actorName } from '../auth.js';
import { COMMANDS } from '../../shared/commands.js';
import { createCommands, completeCommand } from '../services/commands.js';
import { effectiveOverlay } from '../services/deviceConfig.js';
import { isPlainObject } from '../configMerge.js';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  isMaintenanceUrl,
  MAINTENANCE_MESSAGE_MAX,
  restoreSnapshot,
} from '../services/maintenance.js';
import {
  agentRequest,
  agentTarget,
  lanFetchBinary,
  lanRequest,
  lanTarget,
  LAN_ADDRESS_RE,
  normaliseAgentKey,
  remoteRequest,
} from '../services/lanBridge.js';

const Uuid = z.string().uuid();

/** Columns for list views. Never includes key hashes or encrypted secrets. */
export const DEVICE_SUMMARY_SQL = `
  SELECT d.id, d.name, d.group_id, g.name AS group_name, d.profile_id, p.name AS profile_name,
         d.telemetry, d.info, d.ip_address, d.enrolled_at, d.last_seen_at, d.force_unenroll, d.thumb_auto,
         d.reported_config_version, d.desired_version, d.notes, d.maintenance, d.kind,
         (d.agent_key_enc IS NOT NULL) AS has_agent,
         (d.last_seen_at IS NOT NULL AND d.last_seen_at > now() - make_interval(secs => $1)) AS online,
         (SELECT s.id FROM screenshots s WHERE s.device_id = d.id ORDER BY s.received_at DESC, s.id DESC LIMIT 1) AS screenshot_id,
         (SELECT s.received_at FROM screenshots s WHERE s.device_id = d.id ORDER BY s.received_at DESC, s.id DESC LIMIT 1) AS screenshot_at,
         (SELECT count(*) FROM commands c WHERE c.device_id = d.id AND c.status IN ('pending','sent'))::int AS pending_commands,
         (SELECT count(*) FROM alerts a WHERE a.device_id = d.id AND a.state = 'firing')::int AS active_alerts
    FROM devices d
    LEFT JOIN groups g ON g.id = d.group_id
    LEFT JOIN profiles p ON p.id = d.profile_id`;

/** Device ids for a target: explicit ids, a group, or everything. */
export async function resolveTargets(
  ctx: Ctx,
  t: { device_ids?: string[]; group_id?: number | null; all?: boolean },
): Promise<string[]> {
  if (t.all)
    return (await ctx.db.query('SELECT id FROM devices WHERE NOT force_unenroll')).rows.map((r) => r.id);
  if (t.group_id) {
    return (
      await ctx.db.query('SELECT id FROM devices WHERE group_id = $1 AND NOT force_unenroll', [t.group_id])
    ).rows.map((r) => r.id);
  }
  return t.device_ids ?? [];
}

export async function deviceRoutes(app: FastifyInstance, ctx: Ctx) {
  const off = ctx.cfg.offlineAfterSeconds;

  app.get('/api/command-types', async () => COMMANDS);

  app.get('/api/devices', async () => {
    const { rows } = await ctx.db.query(`${DEVICE_SUMMARY_SQL} ORDER BY d.name`, [off]);
    return rows;
  });

  app.get<{ Params: { id: string } }>('/api/devices/:id', async (req) => {
    const id = Uuid.parse(req.params.id);
    const { rows } = await ctx.db.query(`${DEVICE_SUMMARY_SQL} WHERE d.id = $2`, [off, id]);
    const d = rows[0];
    if (!d) throw new HttpError(404, 'Device not found');
    const extra = (
      await ctx.db.query(
        `SELECT reported_config, overrides, config_updated_at, android_id, lan_bridge, lan_address, agent_address,
                agent_key_enc IS NOT NULL AS has_agent,
                rest_api_key_enc IS NOT NULL AS has_rest_key, desired_pin_enc IS NOT NULL AS has_pin_override
           FROM devices WHERE id = $1`,
        [id],
      )
    ).rows[0];
    const { overlay, pin } = await effectiveOverlay(ctx, id);
    return {
      ...d,
      ...extra,
      effective_overlay: overlay,
      pushes_pin: pin !== null,
      config_in_sync: d.desired_version <= d.reported_config_version,
    };
  });

  const lanAddress = z
    .string()
    .trim()
    .max(260)
    .transform((v) => v || null)
    .refine(
      (v) => v === null || (LAN_ADDRESS_RE.test(v) && Number(LAN_ADDRESS_RE.exec(v)?.[1] ?? 1) <= 65535),
      { message: 'Address must be a host or host:port, e.g. 192.168.1.50 or 192.168.1.50:8080' },
    )
    .nullable()
    .optional();
  const Patch = z.object({
    name: z.string().trim().min(1).max(100).optional(),
    group_id: z.number().int().nullable().optional(),
    profile_id: z.number().int().nullable().optional(),
    notes: z.string().max(5000).optional(),
    lan_bridge: z.boolean().optional(),
    lan_address: lanAddress,
    agent_address: lanAddress,
    agent_key: z.string().max(40).optional(),
    thumb_auto: z.boolean().optional(),
  });

  app.patch<{ Params: { id: string } }>('/api/devices/:id', async (req) => {
    const id = Uuid.parse(req.params.id);
    const body = Patch.parse(req.body);
    const before = (await ctx.db.query('SELECT group_id, profile_id, name FROM devices WHERE id = $1', [id]))
      .rows[0];
    if (!before) throw new HttpError(404, 'Device not found');
    const sets: string[] = [];
    const vals: unknown[] = [id];
    const { agent_key, ...cols } = body;
    if (agent_key !== undefined) {
      if (agent_key.trim() === '') {
        sets.push('agent_key_enc = NULL');
      } else {
        const k = normaliseAgentKey(agent_key);
        if (!k)
          throw new HttpError(400, 'The agent code has 16 letters and digits, like ABCD-EFGH-JKLM-NPQR');
        vals.push(ctx.box.encrypt(k));
        sets.push(`agent_key_enc = $${vals.length}`);
      }
    }
    for (const [k, v] of Object.entries(cols)) {
      if (v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    if (sets.length) await ctx.db.query(`UPDATE devices SET ${sets.join(', ')} WHERE id = $1`, vals);
    const configChanged =
      (body.group_id !== undefined && body.group_id !== before.group_id) ||
      (body.profile_id !== undefined && body.profile_id !== before.profile_id);
    if (configChanged) await createCommands(ctx, [id], 'push_config', {}, { actor: actorName(req) });
    bus.publish({ type: 'device', id });
    return { ok: true, pushed: configChanged };
  });

  // Maintenance mode: the kiosk shows a full-screen message instead of its page until it is switched off.
  const Maintenance = z.object({
    on: z.boolean(),
    message: z.string().trim().max(MAINTENANCE_MESSAGE_MAX).optional(),
    device_ids: z.array(Uuid).max(1000).optional(),
    group_id: z.number().int().nullable().optional(),
    all: z.boolean().optional(),
  });
  app.post('/api/maintenance', async (req) => {
    const body = Maintenance.parse(req.body);
    let ids = await resolveTargets(ctx, body);
    // Maintenance mode is a tablet feature: ShellyElevate panels are left alone.
    const panels = await ctx.db.query("SELECT id FROM devices WHERE kind = 'shelly'");
    ids = ids.filter((i) => !panels.rows.some((r) => r.id === i));
    if (ids.length === 0) throw new HttpError(400, 'No target devices that support maintenance mode');
    const actor = actorName(req);
    const message = body.message || DEFAULT_MAINTENANCE_MESSAGE;
    const { rows } = await ctx.db.query(
      'SELECT id, name, maintenance, maintenance_restore, reported_config FROM devices WHERE id = ANY($1::uuid[])',
      [ids],
    );
    if (rows.length !== new Set(ids).size) throw new HttpError(404, 'Device not found');
    for (const d of rows) {
      if (body.on) {
        // Keep what the device showed before maintenance; never record the maintenance page itself.
        let restore = d.maintenance_restore;
        if (!restore) {
          restore = restoreSnapshot(d.reported_config);
          if (isMaintenanceUrl(restore.general?.url)) delete restore.general.url;
        }
        await ctx.db.query('UPDATE devices SET maintenance = $2, maintenance_restore = $3 WHERE id = $1', [
          d.id,
          { message, since: d.maintenance?.since ?? new Date().toISOString(), by: actor },
          restore,
        ]);
      } else {
        await ctx.db.query('UPDATE devices SET maintenance = NULL WHERE id = $1', [d.id]);
      }
      const what = body.on ? `on: "${message}"` : 'off';
      await logActivity(ctx, 'maintenance', `Maintenance mode ${what} for ${d.name}`, {
        deviceId: d.id,
        actor,
      });
    }
    await createCommands(ctx, ids, 'push_config', {}, { actor });
    for (const id of ids) bus.publish({ type: 'device', id });
    return { ok: true, devices: ids.length };
  });

  app.put<{ Params: { id: string } }>('/api/devices/:id/overrides', async (req) => {
    const id = Uuid.parse(req.params.id);
    const body = z.object({ overrides: z.record(z.string(), z.unknown()) }).parse(req.body);
    if (!isPlainObject(body.overrides)) throw new HttpError(400, 'Overrides must be an object');
    const r = await ctx.db.query('UPDATE devices SET overrides = $2 WHERE id = $1', [id, body.overrides]);
    if (!r.rowCount) throw new HttpError(404, 'Device not found');
    await createCommands(ctx, [id], 'push_config', {}, { actor: actorName(req) });
    return { ok: true };
  });

  app.delete<{ Params: { id: string }; Querystring: { now?: string } }>('/api/devices/:id', async (req) => {
    const id = Uuid.parse(req.params.id);
    const d = (await ctx.db.query('SELECT name, kind FROM devices WHERE id = $1', [id])).rows[0];
    if (!d) throw new HttpError(404, 'Device not found');
    // A ShellyElevate panel has nothing to unenroll: it is simply removed.
    if (req.query.now === '1' || d.kind === 'shelly') {
      await ctx.db.query('DELETE FROM devices WHERE id = $1', [id]);
      await fsp.rm(path.join(ctx.cfg.dataDir, 'screenshots', id), { recursive: true, force: true });
      await logActivity(ctx, 'unenroll', `${d.name} deleted by ${actorName(req)}`);
      bus.publish({ type: 'device_removed', id });
      return { ok: true, deleted: true };
    }
    await ctx.db.query('UPDATE devices SET force_unenroll = true WHERE id = $1', [id]);
    await logActivity(ctx, 'unenroll', `${d.name} will be unenrolled at its next heartbeat`, {
      deviceId: id,
      actor: actorName(req),
    });
    bus.publish({ type: 'device', id });
    return { ok: true, deleted: false };
  });

  app.get<{ Params: { id: string }; Querystring: { hours?: string } }>(
    '/api/devices/:id/history',
    async (req) => {
      const id = Uuid.parse(req.params.id);
      const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 90);
      const { rows } = await ctx.db.query(
        `SELECT ts, battery, charging, wifi_dbm, free_storage_mb, free_memory_mb, uptime_s, screen_on, brightness
         FROM telemetry_samples WHERE device_id = $1 AND ts > now() - make_interval(hours => $2) ORDER BY ts`,
        [id, hours],
      );
      return rows;
    },
  );

  // ── ShellyElevate panels (found on the MQTT broker) ──────────────────────────
  app.get('/api/shelly', async () => ({
    mqtt_configured: !!ctx.cfg.mqtt.url,
    connected: ctx.shelly?.connected ?? false,
    found: (await ctx.shelly?.found()) ?? [],
  }));

  const AddPanel = z.object({
    external_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    name: z.string().trim().min(1).max(100),
  });
  app.post('/api/shelly', async (req) => {
    const body = AddPanel.parse(req.body);
    const panel = (await ctx.shelly?.found())?.find((p) => p.external_id === body.external_id);
    if (!panel) throw new HttpError(404, 'That panel is not on the MQTT broker, or is already added');
    const id = crypto.randomUUID();
    await ctx.db.query(
      `INSERT INTO devices(id, name, api_key_hash, kind, external_id, lan_bridge, telemetry, last_seen_at)
       VALUES ($1, $2, $3, 'shelly', $4, false, $5, now())`,
      [
        id,
        body.name,
        crypto.randomBytes(32).toString('hex'), // no key exists for it: panels never use the HTTP protocol
        body.external_id,
        { system: { manufacturer: 'Shelly', model: panel.model, app_version: panel.version } },
      ],
    );
    ctx.shelly!.refresh(body.external_id);
    await logActivity(ctx, 'enroll', `${body.name} (ShellyElevate) added by ${actorName(req)}`, {
      deviceId: id,
    });
    bus.publish({ type: 'device', id });
    return { id };
  });

  // ── Commands ─────────────────────────────────────────────────────────────────
  const Send = z.object({
    type: z.string(),
    params: z.record(z.string(), z.unknown()).default({}),
    device_ids: z.array(Uuid).optional(),
    group_id: z.number().int().nullable().optional(),
    all: z.boolean().optional(),
  });

  app.post('/api/commands', async (req) => {
    const body = Send.parse(req.body);
    const ids = await resolveTargets(ctx, body);
    const created = await createCommands(ctx, ids, body.type, body.params, {
      source: req.auth?.via === 'token' ? 'api' : 'user',
      actor: actorName(req),
    });
    return { commands: created };
  });

  app.get<{ Querystring: { device_id?: string; limit?: string; batch_id?: string } }>(
    '/api/commands',
    async (req) => {
      const limit = Math.min(Number(req.query.limit) || 50, 500);
      const where: string[] = [];
      const vals: unknown[] = [];
      if (req.query.device_id) {
        vals.push(Uuid.parse(req.query.device_id));
        where.push(`c.device_id = $${vals.length}`);
      }
      if (req.query.batch_id) {
        vals.push(Uuid.parse(req.query.batch_id));
        where.push(`c.batch_id = $${vals.length}`);
      }
      vals.push(limit);
      const { rows } = await ctx.db.query(
        `SELECT c.id, c.device_id, d.name AS device_name, c.type, c.params, c.channel, c.status, c.source, c.created_by,
              c.created_at, c.sent_at, c.completed_at, c.expires_at, c.result, c.error_message, c.batch_id, c.apk_id
         FROM commands c JOIN devices d ON d.id = c.device_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY c.created_at DESC LIMIT $${vals.length}`,
        vals,
      );
      return rows;
    },
  );

  app.post<{ Params: { id: string } }>('/api/commands/:id/cancel', async (req) => {
    const id = Uuid.parse(req.params.id);
    const c = (await ctx.db.query('SELECT status FROM commands WHERE id = $1', [id])).rows[0];
    if (!c) throw new HttpError(404, 'Command not found');
    if (c.status !== 'pending') throw new HttpError(409, 'Only a pending command can be cancelled');
    await completeCommand(ctx, id, 'cancelled', null, `Cancelled by ${actorName(req)}`);
    return { ok: true };
  });

  // ── Screenshots ──────────────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>('/api/devices/:id/screenshots', async (req) => {
    const id = Uuid.parse(req.params.id);
    const { rows } = await ctx.db.query(
      'SELECT id, captured_at, received_at, size FROM screenshots WHERE device_id = $1 ORDER BY received_at DESC, id DESC',
      [id],
    );
    return rows;
  });

  app.get<{ Params: { sid: string } }>('/api/screenshots/:sid', async (req, reply) => {
    const sid = Number(req.params.sid);
    if (!Number.isInteger(sid)) throw new HttpError(400, 'Bad id');
    const s = (await ctx.db.query('SELECT path FROM screenshots WHERE id = $1', [sid])).rows[0];
    if (!s || !fs.existsSync(s.path)) throw new HttpError(404, 'Screenshot not found');
    reply.header('Content-Type', 'image/png');
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.send(fs.createReadStream(s.path));
  });

  // ── Activity ─────────────────────────────────────────────────────────────────
  app.get<{ Querystring: { device_id?: string; limit?: string; format?: string } }>(
    '/api/activity',
    async (req, reply) => {
      const limit = Math.min(Number(req.query.limit) || 100, req.query.format === 'csv' ? 100000 : 1000);
      const vals: unknown[] = [limit];
      let where = '';
      if (req.query.device_id) {
        vals.push(Uuid.parse(req.query.device_id));
        where = 'WHERE a.device_id = $2';
      }
      const { rows } = await ctx.db.query(
        `SELECT a.id, a.ts, a.device_id, d.name AS device_name, a.kind, a.message, a.actor
         FROM activity a LEFT JOIN devices d ON d.id = a.device_id ${where} ORDER BY a.ts DESC, a.id DESC LIMIT $1`,
        vals,
      );
      if (req.query.format === 'csv') {
        const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = ['time,device,kind,message,actor'].concat(
          rows.map((r) =>
            [new Date(r.ts).toISOString(), r.device_name, r.kind, r.message, r.actor].map(esc).join(','),
          ),
        );
        reply.header('Content-Type', 'text/csv; charset=utf-8');
        reply.header('Content-Disposition', 'attachment; filename="activity.csv"');
        return lines.join('\n') + '\n';
      }
      return rows;
    },
  );

  // ── LAN bridge (read-only status straight from the tablet) ───────────────────
  app.get<{ Params: { id: string } }>('/api/devices/:id/lan/status', async (req) => {
    const id = Uuid.parse(req.params.id);
    const t = await lanTarget(ctx, id);
    if ('error' in t) return { reachable: false, error: t.error };
    try {
      const r = await lanRequest(ctx, t, 'GET', '/api/status');
      return { reachable: r.ok, status: r.status, data: r.data };
    } catch (e) {
      return { reachable: false, error: (e as Error).message };
    }
  });

  // ── Live view (LAN bridge): the tablet's own screenshot endpoint, and its remote keys ──
  app.get<{ Params: { id: string } }>('/api/devices/:id/lan/screenshot', async (req, reply) => {
    const id = Uuid.parse(req.params.id);
    // KioskHub Agent first: a full-screen capture, Android dialogs included. Falls back to the app's own.
    const agent = await agentTarget(ctx, id);
    let agentError: string | null = null;
    if (agent && 'error' in agent) agentError = agent.error;
    else if (agent) {
      try {
        const a = await lanFetchBinary(ctx, agent, '/v1/screenshot');
        if (a.ok && a.type.startsWith('image/')) {
          return reply
            .header('Cache-Control', 'no-store')
            .header('X-Source', 'agent')
            .type(a.type)
            .send(a.body);
        }
        agentError =
          a.status === 401 ? 'The agent refused the code' : `Agent screenshot failed: HTTP ${a.status}`;
      } catch (e) {
        agentError = `Cannot reach the agent: ${(e as Error).message}`;
      }
    }
    const t = await lanTarget(ctx, id);
    if ('error' in t) throw new HttpError(409, agentError ?? t.error);
    let r;
    try {
      r = await lanFetchBinary(ctx, t, '/api/screenshot');
    } catch (e) {
      throw new HttpError(502, `Cannot reach the tablet on the LAN: ${(e as Error).message}`);
    }
    if (!r.ok) {
      const msg =
        r.status === 401 || r.status === 403 ? 'The tablet refused the REST API key' : `HTTP ${r.status}`;
      throw new HttpError(502, `Tablet screenshot failed: ${msg}`);
    }
    if (!r.type.startsWith('image/')) throw new HttpError(502, 'The tablet did not send an image');
    return reply.header('Cache-Control', 'no-store').type(r.type).send(r.body);
  });

  // KioskHub Agent: what it reports (also the "Test" button in device settings).
  // ── Pairing KioskHub Agent with a QR code ────────────────────────────────────────
  // The dashboard shows a one-time link as a QR code; the agent app scans it and sends its own code there.
  const PAIR_TTL_MS = 10 * 60 * 1000;
  const pairLinks = new Map<string, { deviceId: string; expires: number }>();
  const prunePairLinks = () => {
    const now = Date.now();
    for (const [t, v] of pairLinks) if (v.expires < now) pairLinks.delete(t);
  };

  app.post<{ Params: { id: string } }>('/api/devices/:id/agent/pair-qr', async (req) => {
    const id = Uuid.parse(req.params.id);
    const d = (await ctx.db.query('SELECT id FROM devices WHERE id = $1', [id])).rows[0];
    if (!d) throw new HttpError(404, 'Device not found');
    prunePairLinks();
    for (const [t, v] of pairLinks) if (v.deviceId === id) pairLinks.delete(t);
    const token = randomToken(18);
    const expires = Date.now() + PAIR_TTL_MS;
    pairLinks.set(token, { deviceId: id, expires });
    const url = `${ctx.cfg.publicUrl}/api/v1/agent/pair/?t=${token}`;
    return {
      url,
      expires_at: new Date(expires).toISOString(),
      qr_svg: await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }),
    };
  });

  const PairBody = z.object({
    t: z.string().min(10).max(64),
    code: z.string().max(40),
    port: z.number().int().min(1).max(65535).optional(),
    version: z.string().max(20).optional(),
  });
  app.post(
    '/api/v1/agent/pair/',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const parsed = PairBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Not a pairing request' });
      const body = parsed.data;
      prunePairLinks();
      const link = pairLinks.get(body.t);
      if (!link) {
        return reply
          .code(410)
          .send({ error: 'This pairing code has expired or was already used. Show a new one in KioskHub.' });
      }
      const key = normaliseAgentKey(body.code);
      if (!key) return reply.code(400).send({ error: 'The agent sent an invalid code' });
      pairLinks.delete(body.t);
      const r = await ctx.db.query('UPDATE devices SET agent_key_enc = $2 WHERE id = $1 RETURNING name', [
        link.deviceId,
        ctx.box.encrypt(key),
      ]);
      if (!r.rowCount) return reply.code(404).send({ error: 'The device was removed from KioskHub' });
      const name = r.rows[0].name as string;
      await logActivity(
        ctx,
        'agent',
        `KioskHub Agent${body.version ? ` ${body.version}` : ''} paired by QR`,
        {
          deviceId: link.deviceId,
        },
      );
      bus.publish({ type: 'agent_paired', id: link.deviceId });
      bus.publish({ type: 'device', id: link.deviceId });
      return { ok: true, device: name };
    },
  );

  app.get<{ Params: { id: string } }>('/api/devices/:id/agent', async (req) => {
    const id = Uuid.parse(req.params.id);
    const t = await agentTarget(ctx, id);
    if (!t) throw new HttpError(409, 'No agent code saved for this device');
    if ('error' in t) throw new HttpError(409, t.error);
    const where = new URL(t.baseUrl).host;
    try {
      const info = await lanRequest(ctx, t, 'GET', '/v1/info');
      if (!info.ok) {
        throw new HttpError(
          502,
          info.status === 401
            ? 'The agent refused the code: check it in the KioskHub Agent app'
            : `HTTP ${info.status}`,
        );
      }
      const status = await lanRequest(ctx, t, 'GET', '/v1/status');
      return { address: where, info: info.data, status: status.ok ? status.data : null };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, `Cannot reach the agent at ${where}: ${(e as Error).message}`);
    }
  });

  const lastRemoteLog = new Map<string, number>();
  app.post<{ Params: { id: string } }>('/api/devices/:id/lan/remote', async (req) => {
    const id = Uuid.parse(req.params.id);
    const body = z
      .object({
        key: z.string().optional(),
        keyboard: z.string().optional(),
        text: z.string().optional(),
        tap: z.object({ x: z.number(), y: z.number() }).optional(),
        long_press: z.object({ x: z.number(), y: z.number() }).optional(),
        scroll: z.object({ x: z.number(), y: z.number(), dx: z.number(), dy: z.number() }).optional(),
        global: z.string().optional(),
      })
      .parse(req.body);
    // Taps, swipes, back/home go to KioskHub Agent when the tablet has one; everything else to the app.
    const agent = await agentTarget(ctx, id);
    const agentCall = agentRequest(body);
    const agentOnly = body.long_press !== undefined || body.global !== undefined;
    let t;
    let call;
    if (agent && !('error' in agent) && agentCall) {
      t = agent;
      call = agentCall;
    } else if (agentOnly) {
      if (!agentCall) throw new HttpError(400, 'Unknown remote action');
      throw new HttpError(
        409,
        agent && 'error' in agent ? agent.error : 'This needs KioskHub Agent on the tablet',
      );
    } else {
      call = remoteRequest(body);
      if (!call) throw new HttpError(400, 'Unknown remote action');
      const lt = await lanTarget(ctx, id);
      if ('error' in lt) throw new HttpError(409, lt.error);
      t = lt;
    }
    // One activity entry per user and device per 15 minutes; typed text is never logged.
    const logKey = `${id}:${req.auth?.userId ?? req.auth?.tokenId ?? ''}`;
    if (Date.now() - (lastRemoteLog.get(logKey) ?? 0) > 15 * 60_000) {
      lastRemoteLog.set(logKey, Date.now());
      await logActivity(ctx, 'command', 'Remote control used in live view', {
        deviceId: id,
        actor: actorName(req),
      });
    }
    let r;
    try {
      r = await lanRequest(ctx, t, call.method, call.path, call.body);
    } catch (e) {
      throw new HttpError(
        502,
        `Cannot reach the ${t.keyHeader ? 'agent' : 'tablet'} on the LAN: ${(e as Error).message}`,
      );
    }
    if (!r.ok) {
      const d = r.data as { error?: string } | null;
      throw new HttpError(502, d?.error ? `Tablet: ${d.error}` : `Tablet answered HTTP ${r.status}`);
    }
    return { ok: true };
  });
}
