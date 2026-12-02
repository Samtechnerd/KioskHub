import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../context.js';
import { logActivity } from '../context.js';
import { bus } from '../bus.js';
import { randomToken, sha256 } from '../crypto.js';
import { deepMerge, isPlainObject, type Json } from '../configMerge.js';
import { bumpDesired, effectiveOverlay } from '../services/deviceConfig.js';
import { completeCommand } from '../services/commands.js';
import { COMMAND_BY_TYPE } from '../../shared/commands.js';
import { onHeartbeat } from '../services/telemetry.js';
import { maintenancePage } from '../services/maintenance.js';
import { BRAND } from '../../shared/brand.js';
import { instantAlert } from '../services/alerts.js';

/**
 * The device-facing API, wire-compatible with the cloud client built into the FreeKiosk app
 * (src/utils/CloudSyncService.ts and CloudCommandService.ts in the app's MIT source).
 */

export const normalizeEnrollToken = (t: string) => t.trim().toUpperCase();

interface DeviceRow {
  id: string;
  name: string;
  last_seen_at: Date | null;
  telemetry: Json;
  reported_config: Json | null;
  reported_config_version: number;
  desired_version: number;
  rest_api_key_enc: string | null;
  force_unenroll: boolean;
}

async function authDevice(ctx: Ctx, req: FastifyRequest, deviceId?: string): Promise<DeviceRow | null> {
  const h = req.headers.authorization ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return null;
  const { rows } = await ctx.db.query<DeviceRow>('SELECT * FROM devices WHERE api_key_hash = $1', [
    sha256(m[1].trim()),
  ]);
  const d = rows[0];
  if (!d) return null;
  if (deviceId !== undefined && d.id !== deviceId) return null;
  return d;
}

const unauthorized = (reply: FastifyReply) => reply.code(401).send({ error: 'Invalid device credentials' });

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');

export async function protocolRoutes(app: FastifyInstance, ctx: Ctx) {
  // ── Enrollment ───────────────────────────────────────────────────────────────
  app.post(
    '/api/v1/devices/enroll/',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = (req.body ?? {}) as Json;
      const token = typeof body.token === 'string' ? normalizeEnrollToken(body.token) : '';
      const info = isPlainObject(body.device_info) ? body.device_info : {};
      if (!token) return reply.code(400).send({ error: 'Missing enrollment token' });

      const client = await ctx.db.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(
          `SELECT * FROM enrollment_tokens WHERE token_hash = $1 FOR UPDATE`,
          [sha256(token)],
        );
        const t = rows[0];
        const invalid =
          !t ||
          t.revoked ||
          (t.expires_at && new Date(t.expires_at).getTime() < Date.now()) ||
          (t.max_uses !== null && t.uses >= t.max_uses);
        if (invalid) {
          await client.query('ROLLBACK');
          req.log.info('enrollment refused: invalid, used or expired token');
          return reply.code(403).send({ error: 'Enrollment token is invalid, expired or already used' });
        }

        const id = crypto.randomUUID();
        const apiKey = `khd_${randomToken(32)}`;
        const label = [str(info.manufacturer, 60), str(info.model, 60)].filter(Boolean).join(' ') || 'Tablet';
        const name = `${label} ${id.slice(0, 4)}`;
        await client.query(
          `INSERT INTO devices(id, name, api_key_hash, group_id, profile_id, info, android_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, name, sha256(apiKey), t.group_id, t.profile_id, info, str(info.android_id, 64) || null],
        );
        await client.query('UPDATE enrollment_tokens SET uses = uses + 1 WHERE id = $1', [t.id]);
        // A group or profile on the token: push it with the first heartbeat.
        if (t.group_id || t.profile_id) await bumpDesired(client, [id]);
        await client.query('COMMIT');

        await logActivity(ctx, 'enroll', `${name} enrolled${t.label ? ` with token "${t.label}"` : ''}`, {
          deviceId: id,
          data: { model: info.model, app_version: info.app_version },
        });
        bus.publish({ type: 'device', id });
        return { device_id: id, api_key: apiKey, organization_name: ctx.cfg.orgName };
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  );

  // ── Maintenance message page (what a kiosk shows in maintenance mode; the text is in the fragment) ──
  app.get('/api/v1/kiosk-message/', async (_req, reply) => {
    reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Cache-Control', 'public, max-age=300')
      .header(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
      )
      .header('X-Content-Type-Options', 'nosniff');
    return maintenancePage(BRAND.name);
  });

  // ── Heartbeat ────────────────────────────────────────────────────────────────
  app.post<{ Params: { id: string } }>('/api/v1/devices/:id/heartbeat/', async (req, reply) => {
    const d = await authDevice(ctx, req, req.params.id);
    if (!d) return unauthorized(reply);

    if (d.force_unenroll) {
      await ctx.db.query('DELETE FROM devices WHERE id = $1', [d.id]);
      await fsp.rm(path.join(ctx.cfg.dataDir, 'screenshots', d.id), { recursive: true, force: true });
      await logActivity(ctx, 'unenroll', `${d.name} was removed and told to unenroll`);
      bus.publish({ type: 'device_removed', id: d.id });
      return {
        status: 'ok',
        pending_commands: 0,
        server_time: new Date().toISOString(),
        sync_action: 'none',
        config: null,
        sensitive_config: null,
        config_version: d.reported_config_version,
        force_unenroll: true,
      };
    }

    const body = (req.body ?? {}) as Json;
    const reportedVersion = Number.isFinite(Number(body.config_version)) ? Number(body.config_version) : 0;
    const reportedConfig = isPlainObject(body.config) ? body.config : d.reported_config;
    const telemetry: Json = {};
    for (const k of ['battery', 'network', 'display', 'app', 'system']) {
      if (isPlainObject(body[k])) telemetry[k] = body[k];
    }
    const network = (telemetry.network ?? {}) as Json;
    const system = (telemetry.system ?? {}) as Json;

    // Keep only the REST API key (LAN bridge), encrypted. Other secrets are dropped.
    let restKeyEnc = d.rest_api_key_enc;
    const sensitive = isPlainObject(body.sensitive_config) ? body.sensitive_config : null;
    if (sensitive && typeof sensitive.restApiKey === 'string') {
      if (ctx.box.decrypt(restKeyEnc) !== sensitive.restApiKey) {
        restKeyEnc = sensitive.restApiKey ? ctx.box.encrypt(sensitive.restApiKey) : null;
      }
    }

    const cfgUpdatedAt = typeof body.config_updated_at === 'string' ? new Date(body.config_updated_at) : null;
    await ctx.db.query(
      `UPDATE devices SET telemetry = $2, reported_config = $3, reported_config_version = $4,
              config_updated_at = COALESCE($5, config_updated_at), last_seen_at = now(),
              ip_address = COALESCE($6, ip_address), android_id = COALESCE($7, android_id),
              rest_api_key_enc = $8,
              -- Maintenance ended and the device has applied its page again: nothing left to restore.
              maintenance_restore = CASE WHEN maintenance IS NULL AND $4 >= desired_version THEN NULL
                                         ELSE maintenance_restore END
        WHERE id = $1`,
      [
        d.id,
        telemetry,
        reportedConfig,
        reportedVersion,
        cfgUpdatedAt && !Number.isNaN(cfgUpdatedAt.getTime()) ? cfgUpdatedAt : null,
        str(network.ip_address, 64) || null,
        str(system.android_id, 64) || null,
        restKeyEnc,
      ],
    );

    // Config-channel commands are done once the device reports the version they targeted.
    const done = await ctx.db.query(
      `UPDATE commands SET status = 'success', completed_at = now(), result = '{"applied":true}'
        WHERE device_id = $1 AND channel = 'config' AND status IN ('pending', 'sent') AND target_version <= $2
        RETURNING id`,
      [d.id, reportedVersion],
    );
    for (const c of done.rows) bus.publish({ type: 'command', id: c.id, deviceId: d.id });

    await onHeartbeat(ctx, d, telemetry);

    const pending = await ctx.db.query(
      `SELECT count(*)::int AS n FROM commands
        WHERE device_id = $1 AND channel IN ('command', 'update') AND status = 'pending' AND expires_at > now()`,
      [d.id],
    );

    let syncAction: 'none' | 'apply' = 'none';
    let config: Json | null = null;
    let sensitiveOut: Json | null = null;
    if (d.desired_version > reportedVersion) {
      const { overlay, pin } = await effectiveOverlay(ctx, d.id);
      syncAction = 'apply';
      config = deepMerge(reportedConfig ?? {}, overlay);
      sensitiveOut = pin ? { pin } : null;
      await ctx.db.query(
        `UPDATE commands SET status = 'sent', sent_at = now()
          WHERE device_id = $1 AND channel = 'config' AND status = 'pending'`,
        [d.id],
      );
    }

    bus.publish({ type: 'device', id: d.id });
    return {
      status: 'ok',
      pending_commands: pending.rows[0].n,
      server_time: new Date().toISOString(),
      sync_action: syncAction,
      config,
      sensitive_config: sensitiveOut,
      config_version: Math.max(d.desired_version, reportedVersion),
      force_unenroll: false,
      // playlist_version is deliberately absent: the device keeps its own signage playlist.
    };
  });

  // ── Command queue ────────────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>('/api/v1/devices/:id/commands/', async (req, reply) => {
    const d = await authDevice(ctx, req, req.params.id);
    if (!d) return unauthorized(reply);
    const { rows } = await ctx.db.query(
      `UPDATE commands SET status = 'sent', sent_at = now()
        WHERE id IN (SELECT id FROM commands WHERE device_id = $1 AND channel = 'command' AND status = 'pending'
                       AND expires_at > now() ORDER BY created_at LIMIT 50)
        RETURNING id, type, params, created_at, expires_at`,
      [d.id],
    );
    rows.sort((a, b) => a.created_at - b.created_at);
    // Secrets (e.g. a Wi-Fi password) leave the database once delivered.
    for (const r of rows) {
      const secrets = COMMAND_BY_TYPE[r.type]?.secretParams ?? [];
      if (secrets.length) {
        const red = { ...r.params };
        for (const s of secrets) if (s in red) red[s] = '***';
        await ctx.db.query('UPDATE commands SET params = $2 WHERE id = $1', [r.id, red]);
      }
      bus.publish({ type: 'command', id: r.id, deviceId: d.id });
    }
    return {
      commands: rows.map((r) => ({
        id: r.id,
        type: r.type,
        params: r.params ?? {},
        created_at: new Date(r.created_at).toISOString(),
        expires_at: new Date(r.expires_at).toISOString(),
      })),
    };
  });

  // ── APK update channel ───────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>('/api/v1/devices/:id/updates/', async (req, reply) => {
    const d = await authDevice(ctx, req, req.params.id);
    if (!d) return unauthorized(reply);
    const { rows } = await ctx.db.query(
      `UPDATE commands c SET status = 'sent', sent_at = now()
         FROM apks a
        WHERE c.apk_id = a.id AND c.device_id = $1 AND c.channel = 'update' AND c.status = 'pending'
          AND c.expires_at > now()
        RETURNING c.id, a.id AS apk_id, a.package_name, a.version_name`,
      [d.id],
    );
    for (const r of rows) bus.publish({ type: 'command', id: r.id, deviceId: d.id });
    return rows.map((r) => ({
      command_id: r.id,
      package_name: r.package_name || null,
      version_name: r.version_name || null,
      download_url: `${ctx.cfg.publicUrl}/api/v1/devices/${d.id}/apks/${r.apk_id}/download/`,
    }));
  });

  app.get<{ Params: { id: string; apkId: string } }>(
    '/api/v1/devices/:id/apks/:apkId/download/',
    async (req, reply) => {
      const d = await authDevice(ctx, req, req.params.id);
      if (!d) return unauthorized(reply);
      // Only an APK this device was actually asked to install.
      const { rows } = await ctx.db.query(
        `SELECT a.* FROM apks a JOIN commands c ON c.apk_id = a.id
          WHERE a.id = $1 AND c.device_id = $2 LIMIT 1`,
        [Number(req.params.apkId) || 0, d.id],
      );
      const apk = rows[0];
      if (!apk) return reply.code(404).send({ error: 'Not found' });
      reply.header('Content-Type', 'application/vnd.android.package-archive');
      reply.header('Content-Length', String(apk.size));
      reply.header('Content-Disposition', `attachment; filename="${apk.filename.replace(/"/g, '')}"`);
      return reply.send(fs.createReadStream(apk.path));
    },
  );

  // ── Command results ──────────────────────────────────────────────────────────
  app.post<{ Params: { cmdId: string } }>('/api/v1/commands/:cmdId/result/', async (req, reply) => {
    const d = await authDevice(ctx, req);
    if (!d) return unauthorized(reply);
    const body = (req.body ?? {}) as Json;
    const { rows } = await ctx.db.query(
      'SELECT id, type, status FROM commands WHERE id::text = $1 AND device_id = $2',
      [req.params.cmdId, d.id],
    );
    const cmd = rows[0];
    if (!cmd) return reply.code(404).send({ error: 'Unknown command' });
    if (cmd.status === 'success' || cmd.status === 'error') return { status: 'ok' };
    const ok = body.status === 'success';
    const err = ok ? null : str(body.error_message, 2000) || 'Unknown error';
    await completeCommand(ctx, cmd.id, ok ? 'success' : 'error', body.result ?? null, err);
    if (!ok) {
      await logActivity(
        ctx,
        'command_failed',
        `${d.name}: ${COMMAND_BY_TYPE[cmd.type]?.label ?? cmd.type} failed: ${err}`,
        {
          deviceId: d.id,
        },
      );
      await instantAlert(
        ctx,
        'command_failed',
        d.id,
        `${d.name}: ${COMMAND_BY_TYPE[cmd.type]?.label ?? cmd.type} failed: ${err}`,
      );
    } else if (cmd.type === 'install_apk') {
      await logActivity(ctx, 'apk', `${d.name}: APK installed`, { deviceId: d.id, data: body.result });
    }
    return { status: 'ok' };
  });

  // ── Screenshot upload ────────────────────────────────────────────────────────
  app.post<{ Params: { id: string } }>('/api/v1/devices/:id/screenshot/', async (req, reply) => {
    const d = await authDevice(ctx, req, req.params.id);
    if (!d) return unauthorized(reply);
    if (!req.isMultipart()) return reply.code(400).send({ error: 'Expected multipart/form-data' });

    const dir = path.join(ctx.cfg.dataDir, 'screenshots', d.id);
    await fsp.mkdir(dir, { recursive: true });
    let saved: { file: string; size: number } | null = null;
    let capturedAt = new Date();
    for await (const part of req.parts()) {
      if (part.type === 'file' && part.fieldname === 'image' && !saved) {
        const file = path.join(dir, `${Date.now()}-${randomToken(4)}.png`);
        await pipeline(part.file, fs.createWriteStream(file));
        if (part.file.truncated) {
          await fsp.rm(file, { force: true });
          return reply.code(413).send({ error: 'Screenshot too large' });
        }
        saved = { file, size: (await fsp.stat(file)).size };
      } else if (part.type === 'field' && part.fieldname === 'captured_at') {
        const t = new Date(String(part.value));
        if (!Number.isNaN(t.getTime())) capturedAt = t;
      } else if (part.type === 'file') {
        part.file.resume();
      }
    }
    if (!saved) return reply.code(400).send({ error: 'Missing image' });
    await ctx.db.query('INSERT INTO screenshots(device_id, captured_at, path, size) VALUES ($1,$2,$3,$4)', [
      d.id,
      capturedAt,
      saved.file,
      saved.size,
    ]);
    // Keep the newest N per device.
    const old = await ctx.db.query(
      `DELETE FROM screenshots WHERE device_id = $1 AND id NOT IN
         (SELECT id FROM screenshots WHERE device_id = $1 ORDER BY received_at DESC, id DESC LIMIT $2)
       RETURNING path`,
      [d.id, ctx.cfg.screenshotsKeep],
    );
    for (const r of old.rows) await fsp.rm(r.path, { force: true });
    bus.publish({ type: 'screenshot', deviceId: d.id });
    return { status: 'ok' };
  });

  // ── Unenroll (the device leaves) ─────────────────────────────────────────────
  app.post<{ Params: { id: string } }>('/api/v1/devices/:id/unenroll/', async (req, reply) => {
    const d = await authDevice(ctx, req, req.params.id);
    if (!d) return unauthorized(reply);
    await ctx.db.query('DELETE FROM devices WHERE id = $1', [d.id]);
    await fsp.rm(path.join(ctx.cfg.dataDir, 'screenshots', d.id), { recursive: true, force: true });
    await logActivity(ctx, 'unenroll', `${d.name} unenrolled itself`);
    bus.publish({ type: 'device_removed', id: d.id });
    return { status: 'ok' };
  });
}
