import { openAsBlob } from 'node:fs';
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
  /** Header that carries apiKey: the app's REST API uses X-Api-Key, KioskHub Agent X-Agent-Key. */
  keyHeader?: string;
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
      ...(t.apiKey ? { [t.keyHeader ?? 'X-Api-Key']: t.apiKey } : {}),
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
    headers: t.apiKey ? { [t.keyHeader ?? 'X-Api-Key']: t.apiKey } : {},
    signal: AbortSignal.timeout(ctx.cfg.lanBridgeTimeoutMs),
  });
  return {
    ok: res.ok,
    status: res.status,
    type: res.headers.get('content-type') ?? 'application/octet-stream',
    body: Buffer.from(await res.arrayBuffer()),
  };
}

// ---- KioskHub Agent ------------------------------------------------------------------------------------------
// The optional companion app (agent/ in this repo). An accessibility service with a small HTTP API on port 8091:
// taps, swipes, back/home and full-screen screenshots, which the FreeKiosk app can't do.

export const AGENT_PORT = 8091;

/** Save a file in the tablet's Downloads folder through its agent. Throws with a message for the user. */
export async function sendFileToAgent(
  ctx: Ctx,
  deviceId: string,
  file: { path: string; name: string; sha256: string },
): Promise<string> {
  const t = await agentTarget(ctx, deviceId);
  if (!t) throw new Error('KioskHub Agent is not paired with this device');
  if ('error' in t) throw new Error(t.error);
  const headers = { [t.keyHeader!]: t.apiKey! };
  const call = async (path: string, init: RequestInit, ms: number) => {
    const res = await fetch(t.baseUrl + path, { ...init, signal: AbortSignal.timeout(ms) }).catch(() => {
      throw new Error('Could not reach the agent');
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(data.error ?? `The agent answered HTTP ${res.status}`));
    return data;
  };
  // Ask first: agents before 0.4.0 would just drop the connection on a large upload.
  const info = await call('/v1/info', { headers }, 8000);
  if (!info.can_receive_files) throw new Error('Needs KioskHub Agent 0.4.0 or later (and Android 10+)');
  const saved = await call(
    '/v1/files',
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name),
        'X-File-Sha256': file.sha256,
      },
      body: await openAsBlob(file.path),
    },
    10 * 60_000,
  );
  return String(saved.name ?? file.name);
}
export const GLOBAL_ACTIONS = ['back', 'home', 'recents', 'notifications', 'quick_settings'];

/** Normalise a pairing code as shown in the agent (XXXX-XXXX-XXXX-XXXX); null when it can't be one. */
export function normaliseAgentKey(v: string): string | null {
  const k = v.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return /^[A-HJ-NP-Z2-9]{16}$/.test(k) ? k : null;
}

/** null: no agent paired with this device. */
export async function agentTarget(ctx: Ctx, deviceId: string): Promise<LanTarget | { error: string } | null> {
  const { rows } = await ctx.db.query(
    'SELECT ip_address, lan_bridge, agent_key_enc, agent_address FROM devices WHERE id = $1',
    [deviceId],
  );
  const d = rows[0];
  if (!d) return { error: 'Device not found' };
  if (!d.agent_key_enc) return null;
  if (!d.lan_bridge) return { error: 'LAN bridge is disabled for this device' };
  const host = d.agent_address
    ? lanHostPort(d.agent_address, AGENT_PORT)
    : d.ip_address
      ? `${d.ip_address}:${AGENT_PORT}`
      : null;
  if (!host) return { error: 'Device IP address unknown' };
  return { baseUrl: `http://${host}`, apiKey: ctx.box.decrypt(d.agent_key_enc), keyHeader: 'X-Agent-Key' };
}

const clamp01 = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;

/** Live-view actions the agent performs; null when the action is not an agent one (or invalid). */
export function agentRequest(a: {
  key?: string;
  tap?: { x: number; y: number };
  long_press?: { x: number; y: number };
  scroll?: { x: number; y: number; dx: number; dy: number };
  global?: string;
}): { method: 'POST'; path: string; body: unknown } | null {
  if (a.tap) {
    const { x, y } = a.tap;
    return isFraction(x) && isFraction(y) ? { method: 'POST', path: '/v1/tap', body: { x, y } } : null;
  }
  if (a.long_press) {
    const { x, y } = a.long_press;
    return isFraction(x) && isFraction(y) ? { method: 'POST', path: '/v1/long_press', body: { x, y } } : null;
  }
  if (a.scroll) {
    const { x, y, dx, dy } = a.scroll;
    if (!(isFraction(x) && isFraction(y) && isDelta(dx) && isDelta(dy))) return null;
    // Scrolling content by +dy means a finger moving up by dy.
    return {
      method: 'POST',
      path: '/v1/swipe',
      body: { x1: x, y1: y, x2: clamp01(x - dx), y2: clamp01(y - dy), ms: 300 },
    };
  }
  const g = a.global ?? (a.key === 'back' || a.key === 'home' ? a.key : undefined);
  if (g !== undefined) {
    return GLOBAL_ACTIONS.includes(g) ? { method: 'POST', path: '/v1/global', body: { action: g } } : null;
  }
  return null;
}

/** D-pad style keys of the app's REST API (`/api/remote/<key>`). */
export const REMOTE_KEYS = ['up', 'down', 'left', 'right', 'select', 'back', 'home', 'menu', 'playpause'];

/** Map a live-view remote action to the tablet's REST API call. Returns null when not allowed. */
export function remoteRequest(a: {
  key?: string;
  keyboard?: string;
  text?: string;
  tap?: { x: number; y: number };
  scroll?: { x: number; y: number; dx: number; dy: number };
}): { method: 'GET' | 'POST'; path: string; body?: unknown } | null {
  if (a.tap !== undefined) {
    const { x, y } = a.tap;
    return isFraction(x) && isFraction(y)
      ? { method: 'POST', path: '/api/js', body: { code: tapJs(x, y) } }
      : null;
  }
  if (a.scroll !== undefined) {
    const { x, y, dx, dy } = a.scroll;
    return isFraction(x) && isFraction(y) && isDelta(dx) && isDelta(dy)
      ? { method: 'POST', path: '/api/js', body: { code: scrollJs(x, y, dx, dy) } }
      : null;
  }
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

const isFraction = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
const isDelta = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= -2 && n <= 2;
const num = (n: number) => String(Math.round(n * 10000) / 10000);

/*
 * The app has no touch input. Its REST API can run JavaScript in the kiosk web page, so a tap is a click on the
 * element under the point: the web page fills the screen in kiosk mode, so a fraction of the screenshot is the
 * same fraction of the viewport. Only numbers are interpolated into the code. Native screens (settings, other
 * apps, Android dialogs) can't be tapped this way.
 */
export function tapJs(x: number, y: number): string {
  return (
    `(function(){var x=${num(x)}*innerWidth,y=${num(y)}*innerHeight,e=document.elementFromPoint(x,y);` +
    `if(!e)return;var o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,view:window};` +
    `['pointerdown','mousedown','pointerup','mouseup'].forEach(function(t){` +
    `try{e.dispatchEvent(new (t[0]=='p'&&window.PointerEvent?PointerEvent:MouseEvent)(t,o))}catch(_){}});` +
    `if(e.focus)e.focus();e.click();})()`
  );
}

/** Scroll by a fraction of the viewport: the nearest scrollable element under the start point, else the page. */
export function scrollJs(x: number, y: number, dx: number, dy: number): string {
  return (
    `(function(){var w=innerWidth,h=innerHeight,e=document.elementFromPoint(${num(x)}*w,${num(y)}*h);` +
    `var X=${num(dx)}*w,Y=${num(dy)}*h;` +
    `for(;e&&e!==document.body&&e!==document.documentElement;e=e.parentElement){var s=getComputedStyle(e);` +
    `if((/(auto|scroll)/.test(s.overflowY)&&e.scrollHeight>e.clientHeight)||` +
    `(/(auto|scroll)/.test(s.overflowX)&&e.scrollWidth>e.clientWidth)){e.scrollBy({left:X,top:Y,behavior:'smooth'});return}}` +
    `window.scrollBy({left:X,top:Y,behavior:'smooth'});})()`
  );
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
      case 'open_settings':
        r = await lanRequest(ctx, t, 'POST', '/api/open-settings');
        if (r.status === 404) {
          await completeCommand(ctx, commandId, 'error', r.data, 'Needs FreeKiosk 2.1.0 or later');
          return;
        }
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
