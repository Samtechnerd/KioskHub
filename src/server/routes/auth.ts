import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { HttpError, logActivity } from '../context.js';
import { createSession, destroySession } from '../auth.js';
import { hashPassword, verifyPassword } from '../crypto.js';

const Password = z.string().min(8, 'Password must be at least 8 characters').max(200);
const Email = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(200)
  .regex(/^[^\s@]+@[^\s@]+$|^[a-z0-9._-]+$/i, 'Enter an email or a user name');

// A fixed hash to compare against when the user does not exist (constant-ish timing).
let dummyHash: string | null = null;

export async function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const userCount = async () =>
    (await ctx.db.query('SELECT count(*)::int AS n FROM users')).rows[0].n as number;

  app.get('/api/auth/status', async (req) => ({
    setupRequired: (await userCount()) === 0,
    user: req.auth
      ? { id: req.auth.userId, email: req.auth.email, name: req.auth.name, role: req.auth.role }
      : null,
  }));

  app.post(
    '/api/auth/setup',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = z
        .object({ email: Email, name: z.string().trim().max(100).default(''), password: Password })
        .parse(req.body);
      const hash = await hashPassword(body.password);
      // Only while there is no user at all; the insert is conditional so two racing requests cannot both win.
      const { rows } = await ctx.db.query(
        `INSERT INTO users(email, name, password_hash, role)
       SELECT $1, $2, $3, 'admin' WHERE NOT EXISTS (SELECT 1 FROM users) RETURNING id`,
        [body.email, body.name, hash],
      );
      if (!rows[0]) throw new HttpError(409, 'Setup is already done');
      await createSession(ctx, reply, rows[0].id, req.headers['user-agent']);
      await logActivity(ctx, 'user', `First administrator ${body.email} created`, { actor: body.email });
      return { ok: true };
    },
  );

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = z.object({ email: Email, password: z.string().max(200) }).parse(req.body);
      const { rows } = await ctx.db.query('SELECT id, password_hash FROM users WHERE email = $1', [
        body.email,
      ]);
      const u = rows[0];
      if (!u) {
        dummyHash ??= await hashPassword('dummy-password');
        await verifyPassword(body.password, dummyHash);
        throw new HttpError(401, 'Wrong email or password');
      }
      if (!(await verifyPassword(body.password, u.password_hash)))
        throw new HttpError(401, 'Wrong email or password');
      await createSession(ctx, reply, u.id, req.headers['user-agent']);
      return { ok: true };
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    await destroySession(ctx, req, reply);
    return { ok: true };
  });

  app.post('/api/me/password', async (req) => {
    if (!req.auth || req.auth.via !== 'session') throw new HttpError(401, 'Sign in first');
    const body = z.object({ current: z.string().max(200), password: Password }).parse(req.body);
    const u = (await ctx.db.query('SELECT password_hash FROM users WHERE id = $1', [req.auth.userId]))
      .rows[0];
    if (!u || !(await verifyPassword(body.current, u.password_hash)))
      throw new HttpError(400, 'Current password is wrong');
    await ctx.db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
      req.auth.userId,
      await hashPassword(body.password),
    ]);
    return { ok: true };
  });
}

/** Create the first admin from ADMIN_EMAIL / ADMIN_PASSWORD when the database has no user. */
export async function bootstrapAdmin(ctx: Ctx) {
  const { adminEmail, adminPassword } = ctx.cfg;
  if (!adminEmail || !adminPassword) return;
  const n = (await ctx.db.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
  if (n > 0) return;
  await ctx.db.query(`INSERT INTO users(email, name, password_hash, role) VALUES ($1, '', $2, 'admin')`, [
    adminEmail.trim().toLowerCase(),
    await hashPassword(adminPassword),
  ]);
  ctx.log.info(`created admin user ${adminEmail} from the environment`);
}
