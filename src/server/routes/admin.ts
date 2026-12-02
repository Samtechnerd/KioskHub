import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { HttpError, logActivity } from '../context.js';
import { bus, type BusEvent } from '../bus.js';
import { actorName } from '../auth.js';
import { hashPassword, randomToken, sha256 } from '../crypto.js';
import { BRAND } from '../../shared/brand.js';
import type { MqttBridge } from '../services/mqtt.js';

const IdParam = z.object({ id: z.coerce.number().int() });

export const VERSION = process.env.KIOSKHUB_VERSION || '0.1.0-dev';

export async function adminRoutes(app: FastifyInstance, ctx: Ctx, mqtt: MqttBridge | null) {
  // ── Users (admin only, enforced by the global role hook for writes) ──────────
  app.get('/api/users', async (req) => {
    if (req.auth?.role !== 'admin') throw new HttpError(403, 'Admins only');
    const { rows } = await ctx.db.query(
      'SELECT id, email, name, role, created_at, last_login_at FROM users ORDER BY email',
    );
    return rows;
  });

  const UserBody = z.object({
    email: z.string().trim().toLowerCase().min(1).max(200),
    name: z.string().trim().max(100).default(''),
    role: z.enum(['admin', 'viewer']),
    password: z.string().min(8, 'Password must be at least 8 characters').max(200).optional(),
  });

  app.post('/api/users', async (req) => {
    const b = UserBody.parse(req.body);
    if (!b.password) throw new HttpError(400, 'Password is required');
    try {
      const { rows } = await ctx.db.query(
        'INSERT INTO users(email, name, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id',
        [b.email, b.name, await hashPassword(b.password), b.role],
      );
      await logActivity(ctx, 'user', `User ${b.email} (${b.role}) created`, { actor: actorName(req) });
      return { id: rows[0].id };
    } catch (e: any) {
      if (e.code === '23505') throw new HttpError(409, 'This user exists');
      throw e;
    }
  });

  const lastAdminGuard = async (id: number) => {
    const n = (
      await ctx.db.query(`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND id <> $1`, [id])
    ).rows[0].n;
    if (n === 0) throw new HttpError(409, 'There must be at least one admin');
  };

  app.put('/api/users/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    const b = UserBody.parse(req.body);
    if (b.role !== 'admin') await lastAdminGuard(id);
    const r = await ctx.db.query('UPDATE users SET email=$2, name=$3, role=$4 WHERE id = $1', [
      id,
      b.email,
      b.name,
      b.role,
    ]);
    if (!r.rowCount) throw new HttpError(404, 'User not found');
    if (b.password) {
      await ctx.db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
        id,
        await hashPassword(b.password),
      ]);
      await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    }
    return { ok: true };
  });

  app.delete('/api/users/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    if (id === req.auth?.userId) throw new HttpError(409, 'You cannot delete yourself');
    await lastAdminGuard(id);
    await ctx.db.query('DELETE FROM users WHERE id = $1', [id]);
    return { ok: true };
  });

  // ── API tokens (each user manages their own) ─────────────────────────────────
  app.get('/api/tokens', async (req) => {
    const { rows } = await ctx.db.query(
      'SELECT id, name, prefix, role, created_at, last_used_at FROM api_tokens WHERE user_id = $1 ORDER BY created_at DESC',
      [req.auth!.userId],
    );
    return rows;
  });

  app.post('/api/tokens', async (req) => {
    if (req.auth?.via !== 'session') throw new HttpError(403, 'Create tokens from the dashboard');
    const b = z
      .object({
        name: z.string().trim().min(1).max(100),
        role: z.enum(['admin', 'viewer']).default('viewer'),
      })
      .parse(req.body);
    if (b.role === 'admin' && req.auth.role !== 'admin')
      throw new HttpError(403, 'Viewers can only create viewer tokens');
    const token = `khp_${randomToken(32)}`;
    await ctx.db.query(
      'INSERT INTO api_tokens(user_id, name, token_hash, prefix, role) VALUES ($1,$2,$3,$4,$5)',
      [req.auth.userId, b.name, sha256(token), token.slice(0, 10), b.role],
    );
    return { token };
  });

  app.delete('/api/tokens/:id', async (req) => {
    const { id } = IdParam.parse(req.params);
    await ctx.db.query('DELETE FROM api_tokens WHERE id = $1 AND user_id = $2', [id, req.auth!.userId]);
    return { ok: true };
  });

  // ── Server info ──────────────────────────────────────────────────────────────
  app.get('/api/info', async () => {
    const counts = (
      await ctx.db.query(
        `SELECT (SELECT count(*) FROM devices)::int AS devices,
                (SELECT count(*) FROM devices WHERE last_seen_at > now() - make_interval(secs => $1))::int AS online,
                (SELECT count(*) FROM alerts WHERE state = 'firing')::int AS alerts`,
        [ctx.cfg.offlineAfterSeconds],
      )
    ).rows[0];
    return {
      name: BRAND.name,
      version: VERSION,
      public_url: ctx.cfg.publicUrl,
      https: ctx.cfg.publicUrl.startsWith('https://'),
      org_name: ctx.cfg.orgName,
      smtp_configured: !!ctx.cfg.smtp.host,
      mqtt: mqtt ? mqtt.status() : { enabled: false },
      offline_after_seconds: ctx.cfg.offlineAfterSeconds,
      ...counts,
    };
  });

  // ── Live updates (Server-Sent Events) ────────────────────────────────────────
  app.get('/api/events', (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write('retry: 3000\n\n');
    const send = (e: BusEvent) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25000);
    bus.on('event', send);
    req.raw.on('close', () => {
      clearInterval(ping);
      bus.off('event', send);
    });
    reply.hijack();
  });
}
