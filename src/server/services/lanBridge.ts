import type { Ctx } from '../context.js';
import { CONFIG_PATHS, getPath } from '../configMerge.js';
import { completeCommand } from './commands.js';

/**
 * LAN bridge: a few actions have no cloud command in the app (volume). When the tablet's local
 * REST API is on and reachable from this server, KioskHub calls it with the REST key the app
 * reported in its heartbeat (stored encrypted).
 */
export interface LanTarget {
  baseUrl: string;
  apiKey: string | null;
}

export async function lanTarget(ctx: Ctx, deviceId: string): Promise<LanTarget | { error: string }> {
  const { rows } = await ctx.db.query(
    'SELECT ip_address, lan_address, reported_config, rest_api_key_enc, lan_bridge FROM devices WHERE id = $1',
    [deviceId],
  );
  const d = rows[0];
  if (!d) return { error: 'Device not found' };
  if (!d.lan_bridge) return { error: 'LAN bridge is disabled for this device' };
  if (!d.ip_address && !d.lan_address) return { error: 'Device IP address unknown' };
  if (getPath(d.reported_config, CONFIG_PATHS.restApiEnabled) !== true) {
    return { error: 'The local REST API is off on this device (Settings > Advanced > REST API)' };
  }
  const port = Number(getPath(d.reported_config, CONFIG_PATHS.restApiPort) ?? 8080) || 8080;
  const host = d.lan_address ? lanHostPort(d.lan_address, port) : `${d.ip_address}:${port}`;
  return { baseUrl: `http://${host}`, apiKey: ctx.box.decrypt(d.rest_api_key_enc) };
}

/** "host" or "host:port" (hostname, IPv4, or [IPv6]); null when invalid. */
export const LAN_ADDRESS_RE =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])(?::(\d{1,5}))?$/;

export function lanHostPort(address: string, defaultPort: number): string {
  const m = LAN_ADDRESS_RE.exec(address);
  return m && m[1] ? address : `${address}:${defaultPort}`;
}

export async function lanRequest(
  ctx: Ctx,
  t: LanTarget,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const res = await fetch(`${t.baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(t.apiKey ? { 'X-Api-Key': t.apiKey } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(ctx.cfg.lanBridgeTimeoutMs),
  });
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { ok: res.ok, status: res.status, data };
}

/** Fetch a binary resource (the screenshot) from the tablet. */
export async function lanFetchBinary(
  ctx: Ctx,
  t: LanTarget,
  path: string,
): Promise<{ ok: boolean; status: number; type: string; body: Buffer }> {
  const res = await fetch(`${t.baseUrl}${path}`, {
    headers: t.apiKey ? { 'X-Api-Key': t.apiKey } : {},
    signal: AbortSignal.timeout(ctx.cfg.lanBridgeTimeoutMs),
  });
  return {
    ok: res.ok,
    status: res.status,
    type: res.headers.get('content-type') ?? 'application/octet-stream',
    body: Buffer.from(await res.arrayBuffer()),
  };
}

/** D-pad style keys of the app's REST API (`/api/remote/<key>`). */
export const REMOTE_KEYS = ['up', 'down', 'left', 'right', 'select', 'back', 'home', 'menu', 'playpause'];

/** Map a live-view remote action to the tablet's REST API call. Returns null when not allowed. */
export function remoteRequest(a: {
  key?: string;
  keyboard?: string;
  text?: string;
}): { method: 'GET' | 'POST'; path: string; body?: unknown } | null {
  if (a.key !== undefined) {
    return REMOTE_KEYS.includes(a.key) ? { method: 'POST', path: `/api/remote/${a.key}` } : null;
  }
  if (a.keyboard !== undefined) {
    return /^[a-z0-9]{1,12}$/.test(a.keyboard)
      ? { method: 'POST', path: `/api/remote/keyboard/${a.keyboard}` }
      : null;
  }
  if (a.text !== undefined) {
    return a.text.length > 0 && a.text.length <= 500
      ? { method: 'POST', path: '/api/remote/text', body: { text: a.text } }
      : null;
  }
  return null;
}

export async function runLanCommand(
  ctx: Ctx,
  commandId: string,
  deviceId: string,
  type: string,
  params: Record<string, unknown>,
): Promise<void> {
  const t = await lanTarget(ctx, deviceId);
  if ('error' in t) {
    await completeCommand(ctx, commandId, 'error', null, t.error);
    return;
  }
  await ctx.db.query(`UPDATE commands SET status = 'sent', sent_at = now() WHERE id = $1`, [commandId]);
  try {
    let r;
    switch (type) {
      case 'set_volume':
        r = await lanRequest(ctx, t, 'POST', '/api/volume', { value: Number(params.value) });
        break;
      default:
        await completeCommand(ctx, commandId, 'error', null, `No LAN handler for ${type}`);
        return;
    }
    if (r.ok) await completeCommand(ctx, commandId, 'success', r.data, null);
    else await completeCommand(ctx, commandId, 'error', r.data, `Device answered HTTP ${r.status}`);
  } catch (e) {
    await completeCommand(
      ctx,
      commandId,
      'error',
      null,
      `Cannot reach the device on the LAN: ${(e as Error).message}`,
    );
  }
}
