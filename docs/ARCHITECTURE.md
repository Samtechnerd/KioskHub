# Architecture

```
 Android tablets (FreeKiosk app)            Browser / phone            Home Assistant
   │  HTTPS, every 30 s: heartbeat             │  dashboard (SPA)        │  MQTT discovery
   │  poll commands / updates, results,        │  REST + SSE             │  + REST API tokens
   │  screenshot uploads                       │                         │
   ▼                                           ▼                         ▼
 ┌────────────────────────────────────────────────────────────┐   ┌────────────┐
 │ app (Node 24, Fastify)                                     │──▶│ MQTT broker │
 │  /api/v1/*   device protocol (Bearer device key)           │   └────────────┘
 │  /api/*      dashboard + public API (session / khp_ token) │
 │  /api/events Server-Sent Events                            │──▶ SMTP / webhook / ntfy
 │  /*          React SPA (web/dist)                          │
 │  background: command expiry, alerts, scheduler (croner),   │──▶ tablet local REST API
 │              retention, automatic thumbnails, MQTT bridge  │    (optional "LAN bridge")
 └───────────────┬────────────────────────────────────────────┘
                 │ pg
          ┌──────▼──────┐     volume kioskhub-data: screenshots/, apks/
          │ Postgres 17 │
          └─────────────┘
```

One process, one image, one database. No queue and no cache. The fleets this targets have tens to a few
hundred tablets, and at a 30-second heartbeat that is a few requests per second at most.

## Talking to the tablets

The FreeKiosk app (MIT) has a built-in cloud client whose server URL can be configured. KioskHub implements the
server side of that wire protocol for compatibility. This is the only coupling: nothing is modified on the
tablet. The protocol was learnt by reading the app's client source (`CloudSyncService.ts`,
`CloudCommandService.ts`, `ManagedAppInstallerModule.kt`). The closed-source FreeKiosk Cloud server was not
used or seen. See `PLAN.md` for the full table.

- **Enrollment.** The tablet sends an enrollment token and receives a device id and an API key (`khd_…`). The
  server stores only the key's SHA-256. Tokens can be single-use, can expire, and can pre-assign a group or
  profile. The dashboard QR is `{"url": PUBLIC_URL, "token": …}`, which the app's scanner fills in by itself.
- **Heartbeat** (`POST /api/v1/devices/:id/heartbeat/`). Each heartbeat brings telemetry and the app's
  full settings with their `config_version`. The server keeps the latest telemetry on the `devices` row,
  samples history at most once per `TELEMETRY_SAMPLE_SECONDS`, and detects restarts from uptime. It answers:
  - `pending_commands`: tells the app to fetch `/commands/` and `/updates/`;
  - `sync_action: "apply"` with a merged config, when the server wants a change (below);
  - `force_unenroll`, after the device was removed in the dashboard.
- **Commands** follow `pending → sent → success | error`, or end as `expired` / `cancelled`. Delivery is
  at most once: the row is marked `sent` when the device fetches it. Results are idempotent.
- **Screenshots** arrive as a multipart upload after a `screenshot` command. The newest `SCREENSHOTS_KEEP`
  per device are kept.
- **APKs** are offered on `/updates/` with a per-device download URL that needs the device's key. The URL
  only serves the APK this device was asked to install.

### Configuration model

Settings that the app does not expose as commands (URL, brightness, kiosk lock, PIN, …) are set through config
sync. The effective overlay for a device is, from weakest to strongest:

```
group profile  →  device profile  →  device overrides
```

Every change (a profile edit, a group change, `set_url`, …) bumps the device's `desired_version` to above
anything the device has reported. At the next heartbeat the server replies with
`deepMerge(reported config, overlay)`. This keeps every setting the server does not manage exactly as the
tablet has it. The app applies the config and reports the new version. A config-channel command is marked
`success` once the device reports `config_version ≥` the version it was sent with.

The PIN goes in `sensitive_config` only, and only when one is set. The device reports its REST API key in
`sensitive_config`; the server keeps it encrypted with AES-256-GCM (key derived from `APP_SECRET`) and
throws away every other reported secret (MQTT and basic-auth passwords).

### LAN bridge

The cloud protocol has no volume command and no fast screen capture. When a device's local REST API is on,
the LAN bridge is on for that device, and the server can reach the tablet's IP, the server calls the tablet's
REST API directly with the stored REST key:

- `set_volume` → `POST /api/volume`;
- live view → `GET /api/screenshot`, pulled by the browser through the server about once a second while the
  tab is open (the next frame is requested only after the previous one arrived, the loop pauses in a hidden tab
  and after 10 minutes without activity);
- remote keys → `/api/remote/<key>`, `/api/remote/keyboard/<key>`, `/api/remote/text`;
- taps and scrolls → `/api/js`. The app has no touch input, but it runs JavaScript in the kiosk web page. A click
  on the picture becomes a click on the page element at the same fraction of the viewport (the page fills the
  screen in kiosk mode), a drag or wheel scrolls the nearest scrollable element. Only validated numbers go into
  the generated code. Native screens and Android dialogs can't be tapped this way. Remote use is logged once per user, device and 15 minutes;
  typed text is never logged.

The address is the IP the tablet reports, with the app's REST port. When the server can't reach that IP (NAT, an
emulator, a port forward), a **LAN address** (`host` or `host:port`) set on the device's Settings tab is used instead.
The app's REST screenshot shows the app only: Android system pop-ups on top of it don't appear in live view.

### KioskHub Agent

`agent/` is a small optional Android app (plain Java, built without Gradle). It is an accessibility service with an
HTTP API on port 8091: gestures through `dispatchGesture`, back/home/recents through global actions, and full-screen
captures through `takeScreenshot` (Android 11+). It answers only local addresses and only with its 16-character
pairing code, which KioskHub stores encrypted. When a device has one paired, live view takes its picture from the
agent (falling back to FreeKiosk's) and sends taps, swipes, long presses, back and home to it; the other keys and
typing still go to FreeKiosk. The newest uploaded agent APK is served without sign-in at `/api/v1/agent/download/`
so a tablet can fetch it from a QR code.

These are the only requests the server initiates towards a tablet. The browser never talks to the tablet itself,
so the REST key stays on the server.

### Setup QR (Device Owner)

Android's setup wizard (tap 6 times on the first screen) reads a JSON QR: admin component
`com.freekiosk/com.freekiosk.DeviceAdminReceiver`, APK download URL, APK SHA-256 checksum (base64url), optional
Wi-Fi, and an admin-extras bundle. FreeKiosk's `DeviceAdminReceiver` reads `enroll_token` and `cloud_url` from that
bundle and enrolls on first launch. KioskHub fills the bundle with a fresh enrollment token and `PUBLIC_URL`.
The APK is either one uploaded to KioskHub (served without credentials at
`/api/v1/provisioning/apk/<id>/<sha256>/`, only for `com.freekiosk` packages) or any URL with its checksum.

## Dashboard

React 19 SPA built by Vite into `web/dist`, served by the same Fastify process. It has no UI framework, and the
CSS is hand-written (light/dark, phone layout under 860 px). Data comes from the REST API. One
`EventSource` on `/api/events` tells the pages to refetch what changed, so the device list stays live
without polling. Charts are small hand-rolled SVG: one series each, crosshair tooltip, table view.

## Security

- Passwords: scrypt (N=16384, r=8, p=1) with a per-user salt; timing-safe compare; a dummy hash for unknown users.
- Sessions: 32 random bytes in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` when `PUBLIC_URL` is https.
  The database stores only the SHA-256. Writes with a session must carry a same-host `Origin`.
- Roles: `admin` changes everything; `viewer` is read-only (it can still change its own password and tokens).
  API tokens (`khp_…`) carry a role capped at their owner's.
- Device keys, enrollment tokens, sessions and API tokens are stored hashed. Stored secrets (PINs, REST keys,
  webhook secrets, ntfy tokens) are encrypted with `APP_SECRET`.
- Logs: no request bodies, no headers, no tokens. Per-request access logs are off unless `LOG_LEVEL=debug`.
- Enrollment and login are rate-limited.

## Code map

```
src/shared/      brand constant (rename here), command catalogue shared with the UI
src/server/
  index.ts       entry: config, DB, migrations, listen, shutdown
  app.ts         Fastify setup, auth hook, routes, background timers
  routes/        protocol.ts (device side), devices.ts, fleet.ts (tokens, groups, profiles, APKs),
                 automation.ts (schedules, alerts), admin.ts (users, tokens, info, SSE), auth.ts
  services/      commands, deviceConfig, telemetry, alerts, notify, scheduler, mqtt, lanBridge
  apk.ts         reads package/version from an APK's binary manifest
src/sim/         the simulator: N fake tablets speaking the same protocol
agent/           KioskHub Agent, the optional Android companion app (taps, full-screen live view)
migrations/      SQL, applied in order at startup under an advisory lock
web/             the dashboard
test/            unit tests and API/protocol integration tests (real Postgres)
```

## Simulator

`src/sim` runs N fake tablets (`SIM_DEVICES`) with different profiles: Samsung, Lenovo, an Amazon Fire that is not
Device Owner, a flaky Xiaomi with low battery, and a Rockchip board without a battery. They enroll with
`SIM_ENROLL_TOKEN`, send drifting telemetry, apply config, run commands, render and upload PNG screenshots,
"install" APKs, and expose a fake local REST API for the LAN bridge. Every dashboard feature can be exercised
without a real tablet: `docker compose --profile sim up -d`.
