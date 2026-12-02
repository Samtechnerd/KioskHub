import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { HttpError } from '../context.js';
import { COMMAND_BY_TYPE } from '../../shared/commands.js';
import { validateParams } from '../services/commands.js';
import { validateCron, type Scheduler } from '../services/scheduler.js';
import { ALERT_KINDS } from '../services/alerts.js';
import { sendToChannel, type ChannelRow } from '../services/notify.js';

const IdParam = z.object({ id: z.coerce.number().int() });

export async function automationRoutes(app: FastifyInstance, ctx: Ctx, scheduler: Scheduler) {
  // ── Schedules ────────────────────────────────────────────────────────────────
  app.get('/api/schedules', async () => {
    const { rows } = await ctx.db.query(
      `SELECT s.*, CASE s.target_type WHEN 'group' THEN g.name WHEN 'device' THEN d.name ELSE 'All devices' END AS target_name
         FROM schedules s
         LEFT JOIN groups g ON s.target_type = 'group' AND g.id::text = s.target_id
         LEFT JOIN devices d ON s.target_type = 'device' AND d.id::text = s.target_id
        ORDER BY s.name`,
    );
    return rows.map((r) => ({ ...r, next_run: scheduler.nextRun(r.id) }));
  });

  const ScheduleBody = z.object({
    name: z.string().trim().min(1).max(100),
    cron: z.string().trim().min(1).max(100),
    timezone: z.string().trim().min(1).max(64).default('UTC'),
    target_type: z.enum(['device', 'group', 'all']),
    target_id: z.string().max(64).nullable().default(null),
    action: z.string(),
    params: z.record(z.string(), z.unknown()).default({}),
    enabled: z.boolean().default(true),
  });

  const checkSchedule = (b: z.infer<typeof ScheduleBody>) => {
    try {
      validateCron(b.cron, b.timezone);
    } catch (e) {
      throw new HttpError(400, `Invalid schedule: ${(e as Error).message}`);
    }
    const def = COMMAND_BY_TYPE[b.action];
    if (!def) throw new HttpError(400, 'Unknown action');
    if (def.secretParams?.length) throw new HttpError(400, 'This action cannot be scheduled');
    validateParams(def, b.params);
    if (b.target_type !== 'all' && !b.target_id) throw new HttpError(400, 'Choose a target');
  };

  app.post('/api/schedules', async (req) => {
    const b = ScheduleBody.parse(req.body);
    checkSchedule(b);
    const { rows } = await ctx.db.query(
      `INSERT INTO schedules(name, cron, timezone, target_type, target_id, action, params, enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [
        b.name,
        b.cron,
        b.timezone,
        b.target_type,
        b.target_type === 'all' ? null : b.target_id,
        b.action,
        b.params,
        b.enabled,
      ],
    );
    await scheduler.reload();
    return { id: rows[0].id };
  });

  app.put('/api/schedules/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const b = ScheduleBody.parse(req.body);
    checkSchedule(b);
    const r = await ctx.db.query(
      `UPDATE schedules SET name=$2, cron=$3, timezone=$4, target_type=$5, target_id=$6, action=$7, params=$8, enabled=$9
        WHERE id = $1`,
      [
        id,
        b.name,
        b.cron,
        b.timezone,
        b.target_type,
        b.target_type === 'all' ? null : b.target_id,
        b.action,
        b.params,
        b.enabled,
      ],
    );
    if (!r.rowCount) throw new HttpError(404, 'Schedule not found');
    await scheduler.reload();
    return { ok: true };
  });

  app.delete('/api/schedules/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    await ctx.db.query('DELETE FROM schedules WHERE id = $1', [id]);
    await scheduler.reload();
    return { ok: true };
  });

  app.post('/api/schedules/:id/run', async (req) => {
    const { id } = IdParam.parse(req.params);
    return { result: await scheduler.run(id) };
  });

  app.post('/api/schedules/preview', async (req) => {
    const b = z.object({ cron: z.string(), timezone: z.string().default('UTC') }).parse(req.body);
    try {
      const { Cron } = await import('croner');
      const c = new Cron(b.cron, { timezone: b.timezone, paused: true });
      const runs = c.nextRuns(5);
      c.stop();
      return { valid: true, next: runs };
    } catch (e) {
      return { valid: false, error: (e as Error).message };
    }
  });

  // ── Alert channels ───────────────────────────────────────────────────────────
  const publicChannel = (c: ChannelRow) => ({
    ...c,
    config: {
      ...c.config,
      secret_enc: undefined,
      token_enc: undefined,
      has_secret: !!c.config.secret_enc,
      has_token: !!c.config.token_enc,
    },
  });

  app.get('/api/alert-channels', async () => {
    const { rows } = await ctx.db.query<ChannelRow>('SELECT * FROM alert_channels ORDER BY name');
    return { channels: rows.map(publicChannel), smtp_configured: !!ctx.cfg.smtp.host };
  });

  const ChannelBody = z.object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(['email', 'webhook', 'ntfy']),
    enabled: z.boolean().default(true),
    config: z
      .object({
        to: z.string().max(500).optional(),
        url: z.string().max(1000).optional(),
        secret: z.string().max(500).optional(), // webhook HMAC secret; '' clears
        token: z.string().max(500).optional(), // ntfy access token; '' clears
      })
      .default({}),
  });

  const buildConfig = (b: z.infer<typeof ChannelBody>, prev: Record<string, any> = {}) => {
    const c = b.config;
    if (b.type === 'email' && !c.to) throw new HttpError(400, 'Enter a recipient');
    if (b.type !== 'email' && !/^https?:\/\//.test(c.url ?? ''))
      throw new HttpError(400, 'Enter an http(s) URL');
    const out: Record<string, any> = { to: c.to, url: c.url };
    out.secret_enc =
      c.secret === undefined ? prev.secret_enc : c.secret ? ctx.box.encrypt(c.secret) : undefined;
    out.token_enc = c.token === undefined ? prev.token_enc : c.token ? ctx.box.encrypt(c.token) : undefined;
    return out;
  };

  app.post('/api/alert-channels', async (req) => {
    const b = ChannelBody.parse(req.body);
    const { rows } = await ctx.db.query(
      'INSERT INTO alert_channels(name, type, config, enabled) VALUES ($1,$2,$3,$4) RETURNING id',
      [b.name, b.type, buildConfig(b), b.enabled],
    );
    return { id: rows[0].id };
  });

  app.put('/api/alert-channels/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const b = ChannelBody.parse(req.body);
    const prev = (await ctx.db.query('SELECT config FROM alert_channels WHERE id = $1', [id])).rows[0];
    if (!prev) throw new HttpError(404, 'Channel not found');
    await ctx.db.query('UPDATE alert_channels SET name=$2, type=$3, config=$4, enabled=$5 WHERE id = $1', [
      id,
      b.name,
      b.type,
      buildConfig(b, prev.config),
      b.enabled,
    ]);
    return { ok: true };
  });

  app.delete('/api/alert-channels/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    await ctx.db.query('DELETE FROM alert_channels WHERE id = $1', [id]);
    await ctx.db.query('UPDATE alert_rules SET channel_ids = array_remove(channel_ids, $1)', [id]);
    return { ok: true };
  });

  app.post('/api/alert-channels/:id/test', async (req) => {
    const { id } = IdParam.parse(req.params);
    const ch = (await ctx.db.query<ChannelRow>('SELECT * FROM alert_channels WHERE id = $1', [id])).rows[0];
    if (!ch) throw new HttpError(404, 'Channel not found');
    try {
      await sendToChannel(ctx, ch, {
        title: 'Test notification',
        message: 'If you can read this, the alert channel works.',
        severity: 'info',
        kind: 'test',
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  // ── Alert rules ──────────────────────────────────────────────────────────────
  app.get('/api/alert-rules', async () => {
    const { rows } = await ctx.db.query(
      `SELECT r.*, g.name AS group_name FROM alert_rules r LEFT JOIN groups g ON g.id = r.group_id ORDER BY r.name`,
    );
    return { rules: rows, kinds: ALERT_KINDS };
  });

  const RuleBody = z.object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(['offline', 'low_battery', 'rebooted', 'command_failed', 'storage_low']),
    threshold: z.number().int().min(0).max(1000000).nullable().default(null),
    group_id: z.number().int().nullable().default(null),
    channel_ids: z.array(z.number().int()).default([]),
    enabled: z.boolean().default(true),
  });

  app.post('/api/alert-rules', async (req) => {
    const b = RuleBody.parse(req.body);
    const { rows } = await ctx.db.query(
      `INSERT INTO alert_rules(name, kind, threshold, group_id, channel_ids, enabled) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [b.name, b.kind, b.threshold, b.group_id, b.channel_ids, b.enabled],
    );
    return { id: rows[0].id };
  });

  app.put('/api/alert-rules/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const b = RuleBody.parse(req.body);
    const r = await ctx.db.query(
      `UPDATE alert_rules SET name=$2, kind=$3, threshold=$4, group_id=$5, channel_ids=$6, enabled=$7 WHERE id = $1`,
      [id, b.name, b.kind, b.threshold, b.group_id, b.channel_ids, b.enabled],
    );
    if (!r.rowCount) throw new HttpError(404, 'Rule not found');
    return { ok: true };
  });

  app.delete('/api/alert-rules/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    await ctx.db.query('DELETE FROM alert_rules WHERE id = $1', [id]);
    return { ok: true };
  });

  app.get<{ Querystring: { state?: string; limit?: string } }>('/api/alerts', async (req) => {
    const limit = Math.min(Number(req.query.limit) || 100, 1000);
    const vals: unknown[] = [limit];
    let where = '';
    if (req.query.state === 'firing' || req.query.state === 'resolved') {
      vals.push(req.query.state);
      where = 'WHERE a.state = $2';
    }
    const { rows } = await ctx.db.query(
      `SELECT a.*, d.name AS device_name, r.name AS rule_name FROM alerts a
         LEFT JOIN devices d ON d.id = a.device_id LEFT JOIN alert_rules r ON r.id = a.rule_id
        ${where} ORDER BY a.started_at DESC LIMIT $1`,
      vals,
    );
    return rows;
  });
}
