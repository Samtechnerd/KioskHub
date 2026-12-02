/** Helpers for the FreeKiosk app config object (nested: general / display / security / advanced). */

export type Json = Record<string, unknown>;

export const isPlainObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep merge: objects merge key by key, everything else (arrays included) is replaced. */
export function deepMerge(...layers: unknown[]): Json {
  let out: Json = {};
  for (const layer of layers) {
    if (!isPlainObject(layer)) continue;
    out = mergeTwo(out, layer) as Json;
  }
  return out;
}

function mergeTwo(base: unknown, overlay: unknown): unknown {
  if (!isPlainObject(overlay) || !isPlainObject(base)) return structuredClone(overlay);
  const out: Json = { ...base };
  for (const k of Object.keys(overlay)) out[k] = mergeTwo(base[k], overlay[k]);
  return out;
}

/** Set a dotted path ("general.url") on a nested object, creating intermediate objects. */
export function setPath(obj: Json, dotted: string, value: unknown): Json {
  const keys = dotted.split('.');
  let cur: Json = obj;
  for (const k of keys.slice(0, -1)) {
    if (!isPlainObject(cur[k])) cur[k] = {};
    cur = cur[k] as Json;
  }
  cur[keys[keys.length - 1]] = value;
  return obj;
}

export function getPath(obj: unknown, dotted: string): unknown {
  let cur: unknown = obj;
  for (const k of dotted.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

/** Where well-known settings live in the app config. */
export const CONFIG_PATHS = {
  url: 'general.url',
  displayMode: 'general.displayMode',
  brightness: 'display.defaultBrightness', // 0..1
  orientation: 'display.screenOrientation',
  kioskEnabled: 'security.kioskEnabled',
  restApiEnabled: 'advanced.restApi.enabled',
  restApiPort: 'advanced.restApi.port',
} as const;
