import os from 'node:os';
import { sendFileToAgent } from '../services/lanBridge.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { HttpError, logActivity } from '../context.js';
import { actorName } from '../auth.js';
import { enrollCode, sha256 } from '../crypto.js';
import { normalizeEnrollToken } from './protocol.js';
import { createCommands } from '../services/commands.js';
import { devicesInGroup, devicesUsingProfile } from '../services/deviceConfig.js';
import { isPlainObject } from '../configMerge.js';
import { readApkInfo } from '../apk.js';

const IdParam = z.object({ id: z.coerce.number().int() });

export async function enrollmentPayload(ctx: Ctx, token: string) {
  const qrPayload = JSON.stringify({ url: ctx.cfg.publicUrl, token });
  return {
    token,
    server_url: ctx.cfg.publicUrl,
    qr_payload: qrPayload,
    qr_svg: await QRCode.toString(qrPayload, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }),
    adb_command:
      `adb shell am start -n com.freekiosk/.MainActivity --es pin "YOUR_PIN" ` +
      `--es cloud_url "${ctx.cfg.publicUrl}" --es cloud_token "${token}"`,
  };
}

export const FREEKIOSK_PACKAGE = 'com.freekiosk';
const P = 'android.app.extra.PROVISIONING_';

export interface ProvisioningOptions {
  /** An uploaded FreeKiosk APK served by KioskHub ... */
  apk?: { id: number; sha256: string } | null;
  /** ... or an APK elsewhere (e.g. a GitHub release) with its checksum. */
  apk_url?: string | null;
  apk_checksum?: string | null;
  wifi?: { ssid: string; password?: string; security: 'WPA' | 'WEP' | 'NONE' } | null;
  leave_system_apps?: boolean;
}

/**
 * Android "QR code provisioning" payload (factory-reset setup wizard, tap 6 times on the welcome screen):
 * installs FreeKiosk as Device Owner, and FreeKiosk reads `enroll_token` + `cloud_url` from the admin
 * extras to enroll itself here on first launch (DeviceAdminReceiver / ProvisioningConfig in the app).
 */
export function provisioningPayload(publicUrl: string, token: string, o: ProvisioningOptions) {
  const download = o.apk ? `${publicUrl}/api/v1/provisioning/apk/${o.apk.id}/${o.apk.sha256}/` : o.apk_url;
  const checksum = o.apk ? Buffer.from(o.apk.sha256, 'hex').toString('base64url') : o.apk_checksum;
  if (!download || !checksum)
    throw new HttpError(400, 'Choose an uploaded FreeKiosk APK or give a URL and checksum');
  const payload: Record<string, unknown> = {
    [`${P}DEVICE_ADMIN_COMPONENT_NAME`]: `${FREEKIOSK_PACKAGE}/${FREEKIOSK_PACKAGE}.DeviceAdminReceiver`,
    [`${P}DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION`]: download,
    [`${P}DEVICE_ADMIN_PACKAGE_CHECKSUM`]: checksum,
    [`${P}ADMIN_EXTRAS_BUNDLE`]: { enroll_token: token, cloud_url: publicUrl },
  };
  if (o.leave_system_apps) payload[`${P}LEAVE_ALL_SYSTEM_APPS_ENABLED`] = true;
  if (o.wifi?.ssid) {
    payload[`${P}WIFI_SSID`] = o.wifi.ssid;
    payload[`${P}WIFI_SECURITY_TYPE`] = o.wifi.security;
    if (o.wifi.password && o.wifi.security !== 'NONE') payload[`${P}WIFI_PASSWORD`] = o.wifi.password;
  }
  return payload;
}

export const AGENT_PACKAGE = 'app.kioskhub.agent';

/** Make sure the BOOTSTRAP_ENROLL_TOKEN from the environment exists as a reusable token. */
export async function ensureBootstrapToken(ctx: Ctx) {
  const t = ctx.cfg.bootstrapEnrollToken;
  if (!t) {
    await ctx.db.query('UPDATE enrollment_tokens SET revoked = true WHERE system');
    return;
  }
  const hash = sha256(normalizeEnrollToken(t));
  await ctx.db.query('UPDATE enrollment_tokens SET revoked = true WHERE system AND token_hash <> $1', [hash]);
  await ctx.db.query(
    `INSERT INTO enrollment_tokens(token_hash, label, system) VALUES ($1, 'Bootstrap token (environment)', true)
     ON CONFLICT (token_hash) DO UPDATE SET revoked = false`,
    [hash],
  );
}

export async function fleetRoutes(app: FastifyInstance, ctx: Ctx) {
  // ── Enrollment tokens ────────────────────────────────────────────────────────
  app.get('/api/enrollment-tokens', async () => {
    const { rows } = await ctx.db.query(
      `SELECT t.id, t.label, t.created_at, t.expires_at, t.max_uses, t.uses, t.group_id, g.name AS group_name,
              t.profile_id, p.name AS profile_name, t.revoked, t.system,
              (NOT t.revoked AND (t.expires_at IS NULL OR t.expires_at > now())
                 AND (t.max_uses IS NULL OR t.uses < t.max_uses)) AS active
         FROM enrollment_tokens t LEFT JOIN groups g ON g.id = t.group_id LEFT JOIN profiles p ON p.id = t.profile_id
        ORDER BY t.created_at DESC LIMIT 200`,
    );
    return rows;
  });

  const NewToken = z.object({
    label: z.string().trim().max(100).default(''),
    hours: z
      .number()
      .int()
      .min(1)
      .max(24 * 365)
      .default(ctx.cfg.enrollTokenHours),
    max_uses: z.number().int().min(1).max(10000).nullable().default(1),
    group_id: z.number().int().nullable().default(null),
    profile_id: z.number().int().nullable().default(null),
    provisioning: z
      .object({
        apk_id: z.number().int().nullable().default(null),
        apk_url: z.string().trim().url().max(2000).nullable().default(null),
        apk_checksum: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9_-]{43}$/, 'Checksum: SHA-256 of the APK in base64url, 43 characters')
          .nullable()
          .default(null),
        wifi_ssid: z.string().max(64).default(''),
        wifi_password: z.string().max(128).default(''),
        wifi_security: z.enum(['WPA', 'WEP', 'NONE']).default('WPA'),
        leave_system_apps: z.boolean().default(false),
      })
      .nullable()
      .default(null),
  });

  app.post('/api/enrollment-tokens', async (req) => {
    const b = NewToken.parse(req.body ?? {});
    let prov: ProvisioningOptions | null = null;
    if (b.provisioning) {
      const pr = b.provisioning;
      let apk: ProvisioningOptions['apk'] = null;
      if (pr.apk_id) {
        const a = (await ctx.db.query('SELECT id, sha256, package_name FROM apks WHERE id = $1', [pr.apk_id]))
          .rows[0];
        if (!a) throw new HttpError(404, 'APK not found');
        if (a.package_name !== FREEKIOSK_PACKAGE) {
          throw new HttpError(
            400,
            `That APK is ${a.package_name || 'unknown'}, not FreeKiosk (${FREEKIOSK_PACKAGE})`,
          );
        }
        apk = { id: a.id, sha256: a.sha256 };
      }
      prov = {
        apk,
        apk_url: pr.apk_url,
        apk_checksum: pr.apk_checksum,
        wifi: pr.wifi_ssid
          ? { ssid: pr.wifi_ssid, password: pr.wifi_password, security: pr.wifi_security }
          : null,
        leave_system_apps: pr.leave_system_apps,
      };
      provisioningPayload(ctx.cfg.publicUrl, 'CHECK', prov); // validate before creating the token
    }
    const token = enrollCode();
    await ctx.db.query(
      `INSERT INTO enrollment_tokens(token_hash, label, created_by, expires_at, max_uses, group_id, profile_id)
       VALUES ($1,$2,$3, now() + make_interval(hours => $4), $5, $6, $7)`,
      [sha256(token), b.label, req.auth?.userId ?? null, b.hours, b.max_uses, b.group_id, b.profile_id],
    );
    await logActivity(
      ctx,
      'enroll',
      `Enrollment token${b.label ? ` "${b.label}"` : ''} created${prov ? ' with a setup QR (Device Owner)' : ''}`,
      { actor: actorName(req) },
    );
    const out: Record<string, unknown> = await enrollmentPayload(ctx, token);
    if (prov) {
      const payload = JSON.stringify(provisioningPayload(ctx.cfg.publicUrl, token, prov));
      out.provisioning_payload = payload;
      out.provisioning_qr_svg = await QRCode.toString(payload, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'L',
      });
    }
    return out;
  });

  // The setup wizard downloads FreeKiosk without credentials. Only FreeKiosk APKs are served here,
  // and only to someone who knows both the id and the file's SHA-256.
  app.get<{ Params: { id: string; sha: string } }>(
    '/api/v1/provisioning/apk/:id/:sha/',
    async (req, reply) => {
      const id = Number(req.params.id);
      const sha = String(req.params.sha).toLowerCase();
      if (!Number.isInteger(id) || !/^[0-9a-f]{64}$/.test(sha)) throw new HttpError(404, 'Not found');
      const a = (
        await ctx.db.query(
          'SELECT filename, path, size FROM apks WHERE id = $1 AND sha256 = $2 AND package_name = $3',
          [id, sha, FREEKIOSK_PACKAGE],
        )
      ).rows[0];
      if (!a) throw new HttpError(404, 'Not found');
      return reply
        .type('application/vnd.android.package-archive')
        .header('Content-Length', a.size)
        .header('Content-Disposition', `attachment; filename="${a.filename.replace(/"/g, '')}"`)
        .send(fs.createReadStream(a.path));
    },
  );

  // KioskHub Agent (open source, agent/ in this repo): the newest uploaded build, downloadable on the tablet
  // without signing in, so it can be fetched by scanning a QR code.
  const latestAgent = async () =>
    (
      await ctx.db.query(
        `SELECT id, filename, path, size, version_name FROM apks WHERE package_name = $1
          ORDER BY version_code DESC NULLS LAST, created_at DESC LIMIT 1`,
        [AGENT_PACKAGE],
      )
    ).rows[0];

  app.get('/api/v1/agent/download/', async (_req, reply) => {
    const a = await latestAgent();
    if (!a) throw new HttpError(404, 'KioskHub Agent has not been uploaded to this server');
    return reply
      .type('application/vnd.android.package-archive')
      .header('Content-Length', a.size)
      .header('Content-Disposition', 'attachment; filename="kioskhub-agent.apk"')
      .send(fs.createReadStream(a.path));
  });

  app.get('/api/agent-download', async () => {
    const a = await latestAgent();
    if (!a) return { available: false };
    const url = `${ctx.cfg.publicUrl}/api/v1/agent/download/`;
    return {
      available: true,
      version: a.version_name,
      url,
      qr_svg: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }),
    };
  });

  app.delete('/api/enrollment-tokens/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    await ctx.db.query('UPDATE enrollment_tokens SET revoked = true WHERE id = $1', [id]);
    return { ok: true };
  });

  // ── Groups ───────────────────────────────────────────────────────────────────
  app.get('/api/groups', async () => {
    const { rows } = await ctx.db.query(
      `SELECT g.*, p.name AS profile_name,
              (SELECT count(*) FROM devices d WHERE d.group_id = g.id)::int AS device_count,
              (SELECT count(*) FROM devices d WHERE d.group_id = g.id
                 AND d.last_seen_at > now() - make_interval(secs => $1))::int AS online_count
         FROM groups g LEFT JOIN profiles p ON p.id = g.profile_id ORDER BY g.name`,
      [ctx.cfg.offlineAfterSeconds],
    );
    return rows;
  });

  const GroupBody = z.object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(1000).default(''),
    profile_id: z.number().int().nullable().default(null),
  });

  app.post('/api/groups', async (req) => {
    const b = GroupBody.parse(req.body);
    try {
      const { rows } = await ctx.db.query(
        'INSERT INTO groups(name, description, profile_id) VALUES ($1,$2,$3) RETURNING *',
        [b.name, b.description, b.profile_id],
      );
      return rows[0];
    } catch (e: any) {
      if (e.code === '23505') throw new HttpError(409, 'A group with this name exists');
      throw e;
    }
  });

  app.put('/api/groups/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const b = GroupBody.parse(req.body);
    const before = (await ctx.db.query('SELECT profile_id FROM groups WHERE id = $1', [id])).rows[0];
    if (!before) throw new HttpError(404, 'Group not found');
    await ctx.db.query('UPDATE groups SET name = $2, description = $3, profile_id = $4 WHERE id = $1', [
      id,
      b.name,
      b.description,
      b.profile_id,
    ]);
    let pushed = 0;
    if (before.profile_id !== b.profile_id) {
      const ids = await devicesInGroup(ctx.db, id);
      if (ids.length)
        pushed = (await createCommands(ctx, ids, 'push_config', {}, { actor: actorName(req) })).length;
    }
    return { ok: true, pushed };
  });

  app.delete('/api/groups/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    await ctx.db.query('DELETE FROM groups WHERE id = $1', [id]);
    return { ok: true };
  });

  app.post('/api/groups/:id/members', async (req) => {
    const { id } = IdParam.parse(req.params);
    const b = z
      .object({ device_ids: z.array(z.string().uuid()), remove: z.boolean().default(false) })
      .parse(req.body);
    const g = (await ctx.db.query('SELECT profile_id FROM groups WHERE id = $1', [id])).rows[0];
    if (!g) throw new HttpError(404, 'Group not found');
    if (b.remove) {
      await ctx.db.query('UPDATE devices SET group_id = NULL WHERE id = ANY($1::uuid[]) AND group_id = $2', [
        b.device_ids,
        id,
      ]);
    } else {
      await ctx.db.query('UPDATE devices SET group_id = $2 WHERE id = ANY($1::uuid[])', [b.device_ids, id]);
    }
    if (b.device_ids.length)
      await createCommands(ctx, b.device_ids, 'push_config', {}, { actor: actorName(req) });
    return { ok: true };
  });

  // ── Profiles ─────────────────────────────────────────────────────────────────
  app.get('/api/profiles', async () => {
    const { rows } = await ctx.db.query(
      `SELECT p.id, p.name, p.description, p.config, p.pin_enc IS NOT NULL AS has_pin, p.updated_at, p.created_at,
              (SELECT count(*) FROM groups g WHERE g.profile_id = p.id)::int AS group_count,
              (SELECT count(*) FROM devices d LEFT JOIN groups g ON g.id = d.group_id
                WHERE d.profile_id = p.id OR g.profile_id = p.id)::int AS device_count
         FROM profiles p ORDER BY p.name`,
    );
    return rows;
  });

  const ProfileBody = z.object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(2000).default(''),
    config: z.record(z.string(), z.unknown()).default({}),
    /** undefined = keep, '' = clear, digits = set */
    pin: z
      .string()
      .regex(/^(\d{4,6})?$/, 'PIN must be 4 to 6 digits')
      .optional(),
  });

  app.post('/api/profiles', async (req) => {
    const b = ProfileBody.parse(req.body);
    if (!isPlainObject(b.config)) throw new HttpError(400, 'Config must be an object');
    try {
      const { rows } = await ctx.db.query(
        'INSERT INTO profiles(name, description, config, pin_enc) VALUES ($1,$2,$3,$4) RETURNING id',
        [b.name, b.description, b.config, b.pin ? ctx.box.encrypt(b.pin) : null],
      );
      return { id: rows[0].id };
    } catch (e: any) {
      if (e.code === '23505') throw new HttpError(409, 'A profile with this name exists');
      throw e;
    }
  });

  app.put('/api/profiles/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const b = ProfileBody.parse(req.body);
    const pinSql = b.pin === undefined ? 'pin_enc' : '$5';
    const vals: unknown[] = [id, b.name, b.description, b.config];
    if (b.pin !== undefined) vals.push(b.pin ? ctx.box.encrypt(b.pin) : null);
    const r = await ctx.db.query(
      `UPDATE profiles SET name = $2, description = $3, config = $4, pin_enc = ${pinSql}, updated_at = now() WHERE id = $1`,
      vals,
    );
    if (!r.rowCount) throw new HttpError(404, 'Profile not found');
    const ids = await devicesUsingProfile(ctx.db, id);
    if (ids.length) await createCommands(ctx, ids, 'push_config', {}, { actor: actorName(req) });
    await logActivity(ctx, 'profile', `Profile "${b.name}" saved and pushed to ${ids.length} device(s)`, {
      actor: actorName(req),
    });
    return { ok: true, pushed: ids.length };
  });

  app.delete('/api/profiles/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    await ctx.db.query('DELETE FROM profiles WHERE id = $1', [id]);
    return { ok: true };
  });

  /** Start a profile from what a device runs today. */
  app.post('/api/profiles/from-device/:deviceId', async (req) => {
    const deviceId = z
      .string()
      .uuid()
      .parse((req.params as any).deviceId);
    const b = z.object({ name: z.string().trim().min(1).max(100) }).parse(req.body);
    const d = (await ctx.db.query('SELECT name, reported_config FROM devices WHERE id = $1', [deviceId]))
      .rows[0];
    if (!d) throw new HttpError(404, 'Device not found');
    if (!d.reported_config) throw new HttpError(409, 'This device has not reported its configuration yet');
    try {
      const { rows } = await ctx.db.query(
        'INSERT INTO profiles(name, description, config) VALUES ($1,$2,$3) RETURNING id',
        [b.name, `Copied from ${d.name}`, d.reported_config],
      );
      return { id: rows[0].id };
    } catch (e: any) {
      if (e.code === '23505') throw new HttpError(409, 'A profile with this name exists');
      throw e;
    }
  });

  // ── Send a file ──────────────────────────────────────────────────────────────
  // Pushed straight to each tablet's KioskHub Agent over the LAN; nothing is kept on the server.
  app.post('/api/files', async (req) => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kioskhub-file-'));
    try {
      let file: { path: string; name: string; sha256: string } | null = null;
      let ids: string[] = [];
      for await (const part of req.parts({ limits: { fileSize: ctx.cfg.maxApkMb * 1024 * 1024 } })) {
        if (part.type === 'file' && part.fieldname === 'file' && !file) {
          const target = path.join(dir, 'upload');
          const hash = crypto.createHash('sha256');
          part.file.on('data', (c: Buffer) => hash.update(c));
          await pipeline(part.file, fs.createWriteStream(target));
          if (part.file.truncated) throw new HttpError(413, `File is larger than ${ctx.cfg.maxApkMb} MB`);
          file = { path: target, name: path.basename(part.filename || 'file'), sha256: hash.digest('hex') };
        } else if (part.type === 'field' && part.fieldname === 'device_ids') {
          ids = z.array(z.string().uuid()).max(500).parse(String(part.value).split(','));
        } else if (part.type === 'file') {
          part.file.resume();
        }
      }
      if (!file) throw new HttpError(400, 'Choose a file');
      const { rows } = await ctx.db.query('SELECT id, name FROM devices WHERE id = ANY($1::uuid[])', [ids]);
      if (!rows.length) throw new HttpError(400, 'Choose at least one device');
      const sent = file;
      const results = await Promise.all(
        rows.map(async (d) => {
          try {
            const saved = await sendFileToAgent(ctx, d.id, sent);
            await logActivity(ctx, 'file', `${sent.name} sent to ${d.name} by ${actorName(req)}`, {
              deviceId: d.id,
            });
            return { id: d.id, name: d.name, ok: true, detail: `Saved in Downloads as ${saved}` };
          } catch (e) {
            return { id: d.id, name: d.name, ok: false, detail: (e as Error).message };
          }
        }),
      );
      return { file: sent.name, results };
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  // ── APKs ─────────────────────────────────────────────────────────────────────
  app.get('/api/apks', async () => {
    const { rows } = await ctx.db.query(
      `SELECT a.id, a.filename, a.package_name, a.version_name, a.version_code, a.size, a.sha256, a.created_at,
              (SELECT count(*) FROM commands c WHERE c.apk_id = a.id AND c.status = 'success')::int AS installed,
              (SELECT count(*) FROM commands c WHERE c.apk_id = a.id AND c.status IN ('pending','sent'))::int AS in_progress,
              (SELECT count(*) FROM commands c WHERE c.apk_id = a.id AND c.status IN ('error','expired'))::int AS failed
         FROM apks a ORDER BY a.created_at DESC`,
    );
    return rows;
  });

  app.post('/api/apks', async (req) => {
    if (!req.isMultipart()) throw new HttpError(400, 'Expected multipart/form-data');
    const dir = path.join(ctx.cfg.dataDir, 'apks');
    await fsp.mkdir(dir, { recursive: true });
    const fields: Record<string, string> = {};
    let saved: { file: string; name: string; size: number; sha: string } | null = null;
    for await (const part of req.parts({ limits: { fileSize: ctx.cfg.maxApkMb * 1024 * 1024 } })) {
      if (part.type === 'file') {
        if (saved || part.fieldname !== 'file') {
          part.file.resume();
          continue;
        }
        const file = path.join(dir, `${crypto.randomUUID()}.apk`);
        const hash = crypto.createHash('sha256');
        part.file.on('data', (c: Buffer) => hash.update(c));
        await pipeline(part.file, fs.createWriteStream(file));
        if (part.file.truncated) {
          await fsp.rm(file, { force: true });
          throw new HttpError(413, `APK is larger than ${ctx.cfg.maxApkMb} MB`);
        }
        saved = {
          file,
          name: path.basename(part.filename || 'app.apk').slice(0, 200),
          size: (await fsp.stat(file)).size,
          sha: hash.digest('hex'),
        };
      } else {
        fields[part.fieldname] = String(part.value).slice(0, 200);
      }
    }
    if (!saved) throw new HttpError(400, 'Missing file');
    const info = await readApkInfo(saved.file);
    if (!info && !fields.package_name) {
      await fsp.rm(saved.file, { force: true });
      throw new HttpError(400, 'This does not look like an APK (no readable AndroidManifest.xml)');
    }
    const { rows } = await ctx.db.query(
      `INSERT INTO apks(filename, package_name, version_name, version_code, size, sha256, path, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, package_name, version_name, version_code`,
      [
        saved.name,
        fields.package_name || info?.packageName || '',
        fields.version_name || info?.versionName || '',
        info?.versionCode ?? null,
        saved.size,
        saved.sha,
        saved.file,
        req.auth?.userId ?? null,
      ],
    );
    await logActivity(
      ctx,
      'apk',
      `APK ${saved.name} uploaded (${rows[0].package_name} ${rows[0].version_name})`,
      {
        actor: actorName(req),
      },
    );
    return rows[0];
  });

  app.delete('/api/apks/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const a = (await ctx.db.query('DELETE FROM apks WHERE id = $1 RETURNING path', [id])).rows[0];
    if (a) await fsp.rm(a.path, { force: true });
    return { ok: true };
  });

  app.get('/api/apks/:id/installs', async (req) => {
    const { id } = IdParam.parse(req.params);
    const { rows } = await ctx.db.query(
      `SELECT c.id, c.device_id, d.name AS device_name, c.status, c.created_at, c.completed_at, c.error_message, c.result
         FROM commands c JOIN devices d ON d.id = c.device_id WHERE c.apk_id = $1 ORDER BY c.created_at DESC`,
      [id],
    );
    return rows;
  });
}
