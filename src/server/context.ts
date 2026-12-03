import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from './config.js';
import type { SecretBox } from './crypto.js';
import type { Db } from './db.js';
import { bus } from './bus.js';
import type { ShellyElevate } from './services/shellyElevate.js';

export interface Ctx {
  db: Db;
  cfg: AppConfig;
  box: SecretBox;
  log: FastifyBaseLogger;
  shelly?: ShellyElevate;
}

export async function logActivity(
  ctx: Ctx,
  kind: string,
  message: string,
  opts: { deviceId?: string | null; actor?: string | null; data?: unknown } = {},
): Promise<void> {
  await ctx.db.query('INSERT INTO activity(device_id, kind, message, actor, data) VALUES ($1,$2,$3,$4,$5)', [
    opts.deviceId ?? null,
    kind,
    message,
    opts.actor ?? null,
    opts.data === undefined ? null : JSON.stringify(opts.data),
  ]);
  bus.publish({ type: 'activity' });
}

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
