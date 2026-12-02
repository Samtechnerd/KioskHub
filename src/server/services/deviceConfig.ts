import type { PoolClient } from 'pg';
import type { Ctx } from '../context.js';
import { deepMerge, type Json } from '../configMerge.js';
import { maintenanceOverlay } from './maintenance.js';

type Q = Pick<PoolClient, 'query'>;

/**
 * The overlay KioskHub wants on a device: group profile, then the device's own profile, then
 * per-device overrides. Only the keys present are applied; the app keeps everything else.
 * Maintenance mode goes on top of all of it; once it ends, the page settings it replaced are put
 * back underneath until the device has applied them.
 */
export async function effectiveOverlay(
  ctx: Ctx,
  deviceId: string,
  q: Q = ctx.db,
): Promise<{ overlay: Json; pin: string | null }> {
  const { rows } = await q.query(
    `SELECT d.overrides, d.desired_pin_enc, d.maintenance, d.maintenance_restore,
            gp.config AS group_config, gp.pin_enc AS group_pin,
            dp.config AS device_config, dp.pin_enc AS device_pin
       FROM devices d
       LEFT JOIN groups g ON g.id = d.group_id
       LEFT JOIN profiles gp ON gp.id = g.profile_id
       LEFT JOIN profiles dp ON dp.id = d.profile_id
      WHERE d.id = $1`,
    [deviceId],
  );
  const r = rows[0];
  if (!r) return { overlay: {}, pin: null };
  let overlay = deepMerge(r.group_config ?? {}, r.device_config ?? {}, r.overrides ?? {});
  if (r.maintenance) {
    overlay = deepMerge(overlay, maintenanceOverlay(ctx.cfg.publicUrl, r.maintenance.message ?? ''));
  } else if (r.maintenance_restore) {
    overlay = deepMerge(r.maintenance_restore, overlay);
  }
  const pinEnc = r.desired_pin_enc ?? r.device_pin ?? r.group_pin ?? null;
  return { overlay, pin: ctx.box.decrypt(pinEnc) };
}

/** Ask for a config push to each device: bump desired_version above what the device reported. */
export async function bumpDesired(q: Q, deviceIds: string[]): Promise<Map<string, number>> {
  if (deviceIds.length === 0) return new Map();
  const { rows } = await q.query(
    `UPDATE devices SET desired_version = GREATEST(desired_version, reported_config_version) + 1
      WHERE id = ANY($1::uuid[]) RETURNING id, desired_version`,
    [deviceIds],
  );
  return new Map(rows.map((r) => [r.id as string, r.desired_version as number]));
}

/** Devices that a profile reaches, directly or through a group. */
export async function devicesUsingProfile(q: Q, profileId: number): Promise<string[]> {
  const { rows } = await q.query(
    `SELECT d.id FROM devices d LEFT JOIN groups g ON g.id = d.group_id
      WHERE d.profile_id = $1 OR g.profile_id = $1`,
    [profileId],
  );
  return rows.map((r) => r.id);
}

export async function devicesInGroup(q: Q, groupId: number): Promise<string[]> {
  const { rows } = await q.query('SELECT id FROM devices WHERE group_id = $1', [groupId]);
  return rows.map((r) => r.id);
}
