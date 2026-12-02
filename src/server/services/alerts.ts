import type { Ctx } from '../context.js';
import { logActivity } from '../context.js';
import { bus } from '../bus.js';
import { notifyChannels } from './notify.js';

export type AlertKind = 'offline' | 'low_battery' | 'rebooted' | 'command_failed' | 'storage_low';

export const ALERT_KINDS: { kind: AlertKind; label: string; threshold?: string; def?: number }[] = [
  { kind: 'offline', label: 'Device offline', threshold: 'minutes', def: 5 },
  { kind: 'low_battery', label: 'Low battery (not charging)', threshold: '%', def: 20 },
  { kind: 'storage_low', label: 'Low free storage', threshold: 'MB', def: 500 },
  { kind: 'rebooted', label: 'Device or app restarted' },
  { kind: 'command_failed', label: 'Command failed' },
];

interface Rule {
  id: number;
  name: string;
  kind: AlertKind;
  threshold: number | null;
  group_id: number | null;
  channel_ids: number[];
}

interface DeviceState {
  id: string;
  name: string;
  group_id: number | null;
  last_seen_at: Date | null;
  enrolled_at: Date;
  telemetry: any;
}

/** Whether a stateful rule's condition holds for a device, with a message. */
export function checkCondition(
  rule: Pick<Rule, 'kind' | 'threshold'>,
  d: DeviceState,
  now = Date.now(),
): { firing: boolean; clear: boolean; message: string } {
  switch (rule.kind) {
    case 'offline': {
      const minutes = rule.threshold ?? 5;
      const seen = new Date(d.last_seen_at ?? d.enrolled_at).getTime();
      const away = (now - seen) / 60000;
      return {
        firing: away >= minutes,
        clear: away < minutes,
        message: `${d.name} has not reported for ${Math.round(away)} minutes`,
      };
    }
    case 'low_battery': {
      const limit = rule.threshold ?? 20;
      const level = d.telemetry?.battery?.level;
      const charging = d.telemetry?.battery?.charging === true;
      if (typeof level !== 'number') return { firing: false, clear: true, message: '' };
      return {
        firing: level < limit && !charging,
        // A little hysteresis so a level hovering at the limit does not flap.
        clear: charging || level >= limit + 5,
        message: `${d.name} battery is at ${level}%`,
      };
    }
    case 'storage_low': {
      const limit = rule.threshold ?? 500;
      const free = d.telemetry?.system?.free_storage_mb;
      if (typeof free !== 'number') return { firing: false, clear: true, message: '' };
      return {
        firing: free < limit,
        clear: free >= limit * 1.1,
        message: `${d.name} has ${Math.round(free)} MB of free storage left`,
      };
    }
    default:
      return { firing: false, clear: true, message: '' };
  }
}

async function rulesFor(ctx: Ctx, kinds: AlertKind[]): Promise<Rule[]> {
  const { rows } = await ctx.db.query<Rule>(
    'SELECT * FROM alert_rules WHERE enabled AND kind = ANY($1::text[])',
    [kinds],
  );
  return rows;
}

/** Evaluate stateful rules (offline, low battery, low storage). Called periodically. */
export async function evaluateAlerts(ctx: Ctx): Promise<void> {
  const rules = await rulesFor(ctx, ['offline', 'low_battery', 'storage_low']);
  if (rules.length === 0) return;
  const devices = (
    await ctx.db.query<DeviceState>(
      'SELECT id, name, group_id, last_seen_at, enrolled_at, telemetry FROM devices WHERE NOT force_unenroll',
    )
  ).rows;
  const firing = (await ctx.db.query(`SELECT id, rule_id, device_id FROM alerts WHERE state = 'firing'`))
    .rows;
  const open = new Map(firing.map((a) => [`${a.rule_id}:${a.device_id}`, a.id as number]));

  let changed = false;
  for (const rule of rules) {
    for (const d of devices) {
      if (rule.group_id !== null && d.group_id !== rule.group_id) continue;
      const key = `${rule.id}:${d.id}`;
      const c = checkCondition(rule, d);
      if (c.firing && !open.has(key)) {
        await ctx.db.query(
          `INSERT INTO alerts(rule_id, device_id, kind, message, state, notified) VALUES ($1,$2,$3,$4,'firing',true)`,
          [rule.id, d.id, rule.kind, c.message],
        );
        await logActivity(ctx, 'alert', `Alert: ${c.message}`, { deviceId: d.id });
        await notifyChannels(ctx, rule.channel_ids, {
          title: `${rule.name}: ${d.name}`,
          message: c.message,
          severity: 'warning',
          kind: rule.kind,
          device: { id: d.id, name: d.name },
        });
        changed = true;
      } else if (c.clear && open.has(key)) {
        await ctx.db.query(`UPDATE alerts SET state = 'resolved', resolved_at = now() WHERE id = $1`, [
          open.get(key),
        ]);
        await logActivity(ctx, 'alert', `Resolved: ${rule.name} on ${d.name}`, { deviceId: d.id });
        await notifyChannels(ctx, rule.channel_ids, {
          title: `Resolved: ${rule.name}: ${d.name}`,
          message: `${rule.name} on ${d.name} is back to normal`,
          severity: 'resolved',
          kind: rule.kind,
          device: { id: d.id, name: d.name },
        });
        changed = true;
      }
    }
  }
  // Rules deleted or disabled: close their alerts silently.
  const ruleIds = new Set(rules.map((r) => r.id));
  for (const a of firing) {
    const r = (await ctx.db.query('SELECT enabled, kind FROM alert_rules WHERE id = $1', [a.rule_id]))
      .rows[0];
    if (!r || (!r.enabled && !ruleIds.has(a.rule_id))) {
      await ctx.db.query(`UPDATE alerts SET state = 'resolved', resolved_at = now() WHERE id = $1`, [a.id]);
      changed = true;
    }
  }
  if (changed) bus.publish({ type: 'alert' });
}

/** One-shot alerts (restart, command failure): recorded as resolved events and notified. */
export async function instantAlert(
  ctx: Ctx,
  kind: 'rebooted' | 'command_failed',
  deviceId: string,
  message: string,
) {
  const rules = await rulesFor(ctx, [kind]);
  if (rules.length === 0) return;
  const d = (await ctx.db.query('SELECT id, name, group_id FROM devices WHERE id = $1', [deviceId])).rows[0];
  if (!d) return;
  for (const rule of rules) {
    if (rule.group_id !== null && rule.group_id !== d.group_id) continue;
    await ctx.db.query(
      `INSERT INTO alerts(rule_id, device_id, kind, message, state, resolved_at, notified)
       VALUES ($1,$2,$3,$4,'resolved',now(),true)`,
      [rule.id, d.id, kind, message],
    );
    await notifyChannels(ctx, rule.channel_ids, {
      title: `${rule.name}: ${d.name}`,
      message,
      severity: 'warning',
      kind,
      device: { id: d.id, name: d.name },
    });
  }
  bus.publish({ type: 'alert' });
}
