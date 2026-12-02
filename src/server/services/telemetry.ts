import type { Ctx } from '../context.js';
import { logActivity } from '../context.js';
import type { Json } from '../configMerge.js';
import { instantAlert } from './alerts.js';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const boolOrNull = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

interface Prev {
  id: string;
  name: string;
  last_seen_at: Date | null;
  telemetry: Json;
}

/** Side effects of a heartbeat: came-online / reboot detection, and history samples. */
export async function onHeartbeat(ctx: Ctx, prev: Prev, t: Json): Promise<void> {
  const now = Date.now();
  const wasOffline =
    !prev.last_seen_at || now - new Date(prev.last_seen_at).getTime() > ctx.cfg.offlineAfterSeconds * 1000;
  if (wasOffline) {
    await logActivity(ctx, 'online', `${prev.name} is online`, { deviceId: prev.id });
  }

  const sys = (t.system ?? {}) as Json;
  const prevSys = ((prev.telemetry ?? {}).system ?? {}) as Json;
  const up = num(sys.uptime_seconds);
  const prevUp = num(prevSys.uptime_seconds);
  if (up !== null && prevUp !== null && up + 60 < prevUp) {
    const msg = `${prev.name} restarted (uptime went from ${Math.round(prevUp / 60)} min to ${Math.round(up / 60)} min)`;
    await logActivity(ctx, 'rebooted', msg, { deviceId: prev.id });
    await instantAlert(ctx, 'rebooted', prev.id, msg);
  }

  const last = await ctx.db.query('SELECT max(ts) AS ts FROM telemetry_samples WHERE device_id = $1', [
    prev.id,
  ]);
  const lastTs = last.rows[0]?.ts ? new Date(last.rows[0].ts).getTime() : 0;
  if (now - lastTs >= ctx.cfg.telemetryIntervalSeconds * 1000 - 2000) {
    const b = (t.battery ?? {}) as Json;
    const n = (t.network ?? {}) as Json;
    const d = (t.display ?? {}) as Json;
    await ctx.db.query(
      `INSERT INTO telemetry_samples(device_id, battery, charging, wifi_dbm, free_storage_mb, free_memory_mb,
                                     uptime_s, screen_on, brightness)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        prev.id,
        num(b.level) === null ? null : Math.round(num(b.level)!),
        boolOrNull(b.charging),
        num(n.wifi_signal_dbm) === null ? null : Math.round(num(n.wifi_signal_dbm)!),
        num(sys.free_storage_mb) === null ? null : Math.round(num(sys.free_storage_mb)!),
        num(sys.free_memory_mb) === null ? null : Math.round(num(sys.free_memory_mb)!),
        up === null ? null : Math.round(up),
        boolOrNull(d.screen_on),
        num(d.brightness),
      ],
    );
  }
}

export async function pruneHistory(ctx: Ctx): Promise<void> {
  const days = `${ctx.cfg.retentionDays} days`;
  await ctx.db.query('DELETE FROM telemetry_samples WHERE ts < now() - $1::interval', [days]);
  await ctx.db.query('DELETE FROM activity WHERE ts < now() - $1::interval', [days]);
  await ctx.db.query(
    `DELETE FROM commands WHERE created_at < now() - $1::interval AND status NOT IN ('pending', 'sent')`,
    [days],
  );
  await ctx.db.query(`DELETE FROM alerts WHERE state = 'resolved' AND started_at < now() - $1::interval`, [
    days,
  ]);
}
