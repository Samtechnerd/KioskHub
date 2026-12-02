import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from './context.js';
import { randomToken, sha256 } from './crypto.js';

export const SESSION_COOKIE = 'kh_session';
export type Role = 'admin' | 'viewer';

export interface AuthInfo {
  userId: number;
  email: string;
  name: string;
  role: Role;
  via: 'session' | 'token';
  tokenId?: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthInfo;
  }
}

export async function resolveAuth(ctx: Ctx, req: FastifyRequest): Promise<AuthInfo | null> {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+khp_/i.test(h)) {
    const token = h.replace(/^Bearer\s+/i, '').trim();
    const { rows } = await ctx.db.query(
      `SELECT t.id AS token_id, t.role AS token_role, u.id, u.email, u.name, u.role
         FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1`,
      [sha256(token)],
    );
    const r = rows[0];
    if (!r) return null;
    await ctx.db.query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1', [r.token_id]);
    // A token never has more power than its owner has today.
    const role: Role = r.role === 'admin' && r.token_role === 'admin' ? 'admin' : 'viewer';
    return { userId: r.id, email: r.email, name: r.name, role, via: 'token', tokenId: r.token_id };
  }
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (!cookie) return null;
  const { rows } = await ctx.db.query(
    `SELECT u.id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > now()`,
    [sha256(cookie)],
  );
  const r = rows[0];
  if (!r) return null;
  return { userId: r.id, email: r.email, name: r.name, role: r.role, via: 'session' };
}

export async function createSession(ctx: Ctx, reply: FastifyReply, userId: number, userAgent?: string) {
  const token = randomToken(32);
  await ctx.db.query(
    `INSERT INTO sessions(id, user_id, expires_at, user_agent) VALUES ($1, $2, now() + $3::interval, $4)`,
    [sha256(token), userId, `${ctx.cfg.sessionDays} days`, (userAgent ?? '').slice(0, 200)],
  );
  await ctx.db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
  await ctx.db.query('DELETE FROM sessions WHERE expires_at < now()');
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.cfg.cookieSecure,
    maxAge: ctx.cfg.sessionDays * 86400,
  });
}

export async function destroySession(ctx: Ctx, req: FastifyRequest, reply: FastifyReply) {
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (cookie) await ctx.db.query('DELETE FROM sessions WHERE id = $1', [sha256(cookie)]);
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export const actorName = (req: FastifyRequest) =>
  req.auth ? `${req.auth.name || req.auth.email}${req.auth.via === 'token' ? ' (API)' : ''}` : null;
