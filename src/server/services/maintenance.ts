import { isPlainObject, type Json } from '../configMerge.js';

export const MAINTENANCE_MESSAGE_MAX = 200;
export const DEFAULT_MAINTENANCE_MESSAGE = 'Under maintenance';

/** The full-screen message page a kiosk shows in maintenance mode. The text travels in the fragment. */
export function maintenanceUrl(publicUrl: string, message: string): string {
  return `${publicUrl.replace(/\/$/, '')}/api/v1/kiosk-message/#${encodeURIComponent(message)}`;
}

/** What maintenance mode puts on top of a device's configuration. */
export function maintenanceOverlay(publicUrl: string, message: string): Json {
  return {
    general: {
      displayMode: 'webview',
      url: maintenanceUrl(publicUrl, message),
      dashboardMode: false,
      urlRotation: { enabled: false },
      urlPlanner: { enabled: false },
    },
  };
}

/**
 * The settings maintenance mode replaces, as the device last reported them, so they can be put back.
 * Only keys the device reported are kept.
 */
export function restoreSnapshot(reported: Json | null | undefined): Json {
  const g = isPlainObject(reported?.general) ? (reported!.general as Json) : {};
  const out: Json = {};
  for (const k of ['displayMode', 'url', 'dashboardMode'] as const) if (k in g) out[k] = g[k];
  for (const k of ['urlRotation', 'urlPlanner'] as const) {
    const sub = g[k];
    if (isPlainObject(sub) && 'enabled' in sub) out[k] = { enabled: sub.enabled };
  }
  return { general: out };
}

/** True when a URL is (any version of) the maintenance page. */
export function isMaintenanceUrl(url: unknown): boolean {
  return typeof url === 'string' && url.includes('/api/v1/kiosk-message/');
}

/** The page itself: no external requests, no scripts beyond reading the fragment. */
export function maintenancePage(brand: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>${brand}</title>
<style>
  html,body{margin:0;height:100%;background:#0d1117;color:#e8ecf3;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
    -webkit-user-select:none;user-select:none;overflow:hidden}
  main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:6vmin;box-sizing:border-box;gap:4vmin}
  svg{width:16vmin;height:16vmin;stroke:#f5a524;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
  h1{margin:0;font-size:clamp(28px,8vmin,96px);font-weight:750;letter-spacing:-.02em;line-height:1.1;max-width:22ch;overflow-wrap:anywhere}
  p{margin:0;color:#8b95a7;font-size:clamp(14px,3.2vmin,30px);font-variant-numeric:tabular-nums}
</style></head>
<body><main>
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/></svg>
<h1 id="m">Under maintenance</h1>
<p id="t"></p>
</main>
<script>
  function show(){var h=location.hash.slice(1);var m='';try{m=decodeURIComponent(h)}catch(e){m=h}
    document.getElementById('m').textContent=m.trim()||'Under maintenance';document.title=m||'Under maintenance'}
  function tick(){var d=new Date();document.getElementById('t').textContent=
    d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}
  window.addEventListener('hashchange',show);show();tick();setInterval(tick,10000);
  document.addEventListener('contextmenu',function(e){e.preventDefault()});
</script>
</body></html>`;
}
