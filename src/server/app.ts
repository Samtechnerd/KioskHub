import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { AppConfig } from './config.js';
import { SecretBox } from './crypto.js';
import { createPool, migrate } from './db.js';
import { HttpError, type Ctx } from './context.js';
import { resolveAuth } from './auth.js';
import { protocolRoutes } from './routes/protocol.js';
import { authRoutes, bootstrapAdmin } from './routes/auth.js';
import { deviceRoutes } from './routes/devices.js';
import { ensureBootstrapToken, fleetRoutes } from './routes/fleet.js';
import { automationRoutes } from './routes/automation.js';
import { adminRoutes } from './routes/admin.js';
import { Scheduler } from './services/scheduler.js';
import { MqttBridge } from './services/mqtt.js';
import { ShellyElevate } from './services/shellyElevate.js';
import { evaluateAlerts } from './services/alerts.js';
import { expireCommands, createCommands } from './services/commands.js';
import { pruneHistory } from './services/telemetry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.resolve(here, '../../web/dist');

/** Paths under /api/ reachable without a user session. */
const PUBLIC_API = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/setup',
  '/api/auth/logout',
]);
/** Writes a viewer may still do (their own account). */
const VIEWER_WRITES = [/^\/api\/auth\/logout$/, /^\/api\/me\/password$/, /^\/api\/tokens(\/\d+)?$/];

export interface App {
  app: FastifyInstance;
  ctx: Ctx;
  close: () => Promise<void>;
}

export async function buildApp(cfg: AppConfig): Promise<App> {
  const app = Fastify({
    logger: {
      level: cfg.logLevel,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'],
    },
    routerOptions: { ignoreTrailingSlash: true },
    trustProxy: true,
    bodyLimit: 8 * 1024 * 1024,
  });
  // Per-request access logs only at debug level: heartbeats every 30 s per device are noise.
  if (cfg.logLevel !== 'debug' && cfg.logLevel !== 'trace') {
    app.addHook('onRoute', (r) => {
      r.logLevel = 'warn';
    });
  }

  if (!cfg.appSecret) {
    app.log.warn('APP_SECRET is not set: using an insecure development key. Set APP_SECRET in production.');
  }
  const db = createPool(cfg.databaseUrl);
  await migrate(db, (m) => app.log.info(m));
  const ctx: Ctx = { db, cfg, box: new SecretBox(cfg.appSecret ?? 'insecure-dev-secret'), log: app.log };
  fs.mkdirSync(cfg.dataDir, { recursive: true });

  await bootstrapAdmin(ctx);
  await ensureBootstrapToken(ctx);

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 2, fields: 20 } });
  await app.register(rateLimit, { global: false });

  // Some clients send JSON with an empty body (e.g. a POST with Content-Type and nothing else).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const s = (body as string).trim();
    if (!s) return done(null, {});
    try {
      done(null, JSON.parse(s));
    } catch {
      const err = new HttpError(400, 'Invalid JSON body');
      done(err, undefined);
    }
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.code(400).send({ error: `${first.path.join('.') || 'body'}: ${first.message}` });
    }
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500)
      return reply.code(err.statusCode).send({ error: err.message });
    req.log.error({ err }, 'request failed');
    return reply.code(500).send({ error: 'Internal error' });
  });

  // Dashboard API authentication and authorization.
  app.addHook('onRequest', async (req, reply) => {
    const url = req.url.split('?')[0];
    if (!url.startsWith('/api/') || url.startsWith('/api/v1/')) return;
    req.auth = (await resolveAuth(ctx, req)) ?? undefined;
    if (PUBLIC_API.has(url)) return;
    if (!req.auth) return reply.code(401).send({ error: 'Sign in required' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.auth.via === 'session') {
        // CSRF: cookies are SameSite=Lax; also refuse a foreign Origin outright.
        const origin = req.headers.origin;
        let originHost: string | null;
        try {
          originHost = origin ? new URL(origin).host : null;
        } catch {
          originHost = 'invalid';
        }
        if (originHost && originHost !== req.headers.host) {
          return reply.code(403).send({ error: 'Cross-origin request refused' });
        }
      }
      if (req.auth.role !== 'admin' && !VIEWER_WRITES.some((r) => r.test(url))) {
        return reply.code(403).send({ error: 'Read-only account' });
      }
    }
  });

  app.get('/api/health', async (_req, reply) => {
    try {
      await db.query('SELECT 1');
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'db_unavailable' });
    }
  });

  const scheduler = new Scheduler(ctx);
  const mqtt = cfg.mqtt.url ? new MqttBridge(ctx) : null;
  ctx.shelly = new ShellyElevate(ctx); // idle without MQTT_URL

  await protocolRoutes(app, ctx);
  await authRoutes(app, ctx);
  await deviceRoutes(app, ctx);
  await fleetRoutes(app, ctx);
  await automationRoutes(app, ctx, scheduler);
  await adminRoutes(app, ctx, mqtt);

  // The dashboard (built SPA), with client-side routing fallback.
  if (fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
    await app.register(fastifyStatic, { root: WEB_DIST, wildcard: false, index: ['index.html'] });
    app.get('/*', (req, reply) => {
      const p = req.url.split('?')[0];
      const file = path.join(WEB_DIST, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
      if (p !== '/' && file.startsWith(WEB_DIST) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        if (p.startsWith('/assets/')) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        return reply.sendFile(path.relative(WEB_DIST, file));
      }
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html');
    });
  }
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Not found' }));

  // Background jobs.
  const timers: NodeJS.Timeout[] = [];
  if (cfg.backgroundJobs) {
    await scheduler.reload();
    mqtt?.start();
    ctx.shelly.start();
    const safe = (name: string, fn: () => Promise<unknown>) => () =>
      void fn().catch((e) => app.log.warn({ err: (e as Error).message }, `${name} failed`));
    timers.push(
      setInterval(
        safe('expire', () => expireCommands(ctx)),
        30_000,
      ),
    );
    timers.push(
      setInterval(
        safe('alerts', () => evaluateAlerts(ctx)),
        30_000,
      ),
    );
    timers.push(
      setInterval(
        safe('prune', () => pruneHistory(ctx)),
        3_600_000,
      ),
    );
    timers.push(
      setInterval(
        safe('thumbnails', () => autoThumbnails(ctx)),
        60_000,
      ),
    );
  }

  return {
    app,
    ctx,
    close: async () => {
      timers.forEach(clearInterval);
      scheduler.stop();
      await mqtt?.stop();
      await ctx.shelly?.stop();
      await app.close();
      await db.end();
    },
  };
}

/** Devices with periodic thumbnails: ask for a screenshot when the last one is older than THUMBNAIL_MINUTES. */
async function autoThumbnails(ctx: Ctx) {
  const { rows } = await ctx.db.query(
    `SELECT d.id FROM devices d
      WHERE (CASE WHEN d.kind = 'shelly' THEN d.lan_address IS NOT NULL ELSE d.thumb_auto OR $3 END)
        AND d.last_seen_at > now() - make_interval(secs => $1)
        AND NOT EXISTS (SELECT 1 FROM screenshots s WHERE s.device_id = d.id AND s.received_at > now() - make_interval(mins => $2))
        AND NOT EXISTS (SELECT 1 FROM commands c WHERE c.device_id = d.id AND c.type = 'screenshot' AND c.status IN ('pending','sent'))`,
    [ctx.cfg.offlineAfterSeconds, ctx.cfg.thumbnailMinutes, ctx.cfg.autoThumbnails],
  );
  for (const r of rows)
    await createCommands(ctx, [r.id], 'screenshot', {}, { source: 'system', actor: 'thumbnails' });
}
