# KioskHub — Plan

KioskHub is a self-hosted fleet manager for Android tablets that run the FreeKiosk app (MIT).
"KioskHub" is a placeholder name, defined once in `src/shared/brand.ts`.

## 1. Research findings

Source read: `RushB-fr/freekiosk` at commit `d7d2d36` (app `2.1.0-beta.4`, 2026-12-01), cloned into
`../kioskhub-research/freekiosk` (outside this repo). Files read: `docs/cloud.md`, `docs/rest-api.md`,
`docs/MQTT.md`, `docs/adb-configuration.md` (cloud enrollment), `src/utils/CloudSyncService.ts`,
`src/utils/CloudCommandService.ts`, `src/utils/storage.ts` (export/importConfig), `src/utils/secureStorage.ts`,
`src/utils/SignagePlaylist.ts`, `src/utils/ManagedAppInstaller.ts`, `ManagedAppInstallerModule.kt`,
`src/screens/settings/tabs/AdvancedTab.tsx` (enrollment UI + QR parsing).

### Can the app's built-in cloud client talk to our server? **Yes.**

- The server URL is configurable. On the tablet: *Settings > Advanced > Cloud Management* has a
  "Cloud URL" field next to the token field. Over ADB: `--es cloud_url "https://…" --es cloud_token "…"`.
  In a provisioning QR: the same keys go in the admin extras bundle. `docs/cloud.md` says so explicitly
  ("the app can point to another address with `cloud_url`").
- The tablet's **QR scanner** (Cloud Management screen) accepts a JSON payload `{"url": "...", "token": "..."}`
  and fills **both** fields. Our dashboard shows exactly that QR.
- The client has been in the app since **2.0.0-beta.1** (2026-08-28). The 1.2.20-beta.6 build shipped it disabled.
- Plain `http://` works for the device API: the app's network security config permits cleartext traffic.
  **Exception: APK installs refuse a non-HTTPS download URL** (`ManagedAppInstallerModule.kt`), and they need
  FreeKiosk to be **Device Owner**.

### Device protocol (all JSON, device auth = `Authorization: Bearer <device api key>`)

| Call | Purpose |
|---|---|
| `POST /api/v1/devices/enroll/` `{token, device_info:{model, manufacturer, android_version, app_version, serial_number, capabilities[], form_factor, android_id?}}` → `{device_id, api_key, organization_name}`; errors → `{error}` with 4xx | Enrollment. **The app wipes its local settings after a successful enrollment.** |
| `POST /api/v1/devices/{id}/heartbeat/` every 30 s, body = telemetry (`battery{level,charging}`, `network{wifi_ssid, wifi_signal_dbm, ethernet_connected, ip_address, cellular_*}`, `display{screen_on, brightness}`, `app{current_url, kiosk_mode, device_owner, capabilities}`, `system{app_version, model, manufacturer, android_version, android_id, form_factor, free_storage_mb, free_memory_mb, uptime_seconds, timezone…}`) + `config` (the full app settings object) + `config_version` + `config_updated_at` + `sensitive_config` (MQTT password, REST API key, basic-auth password). Response: `{status, pending_commands, server_time, sync_action:'none'|'apply', config, sensitive_config, config_version, force_unenroll, playlist_version?}` | Telemetry, config sync (server → device by `sync_action:'apply'`), command signalling, remote unenroll. A 401/403 is only acted on after 30 min / 5 attempts. |
| `GET /api/v1/devices/{id}/commands/` → `{commands:[{id,type,params,created_at,expires_at}]}` | Command queue, polled when `pending_commands > 0`. |
| `GET /api/v1/devices/{id}/updates/` → `[{command_id, package_name, version_name, download_url}]` | APK install channel. The device downloads `download_url` with its Bearer key. |
| `POST /api/v1/commands/{id}/result/` `{status:'success'|'error', result, error_message}` | Command results. 4xx = final, 5xx = retried. |
| `POST /api/v1/devices/{id}/screenshot/` multipart `image` (PNG) + `captured_at` | Screenshot upload after a `screenshot` command. |
| `POST /api/v1/devices/{id}/unenroll/` | Device left. |
| `GET …/playlist…` (signage) | Only fetched when the heartbeat carries `playlist_version`; **we omit it**, so the device keeps its own playlist. |

Cloud command types the app executes: `screen_on, screen_off, reload, screensaver_on, screensaver_off, wake,
speak{text}, play_sound{url}, audio_stop, reboot, clear_cache, toast{message}, execute_js{code},
launch_app{package_name}, screenshot, add_wifi_network{ssid,password}`.
Not commands but **config** (pushed through heartbeat `sync_action:'apply'`): URL (`general.url`), brightness
(`display.defaultBrightness`, 0–1), kiosk lock (`security.kioskEnabled`), display mode, orientation, etc.

### What is possible / impossible on this path

| Feature | Status |
|---|---|
| Enrollment by QR / token / ADB / provisioning QR | ✅ native protocol |
| Live telemetry (battery, charging, Wi-Fi, IP, storage, memory, screen, URL, app version, uptime) | ✅ every 30 s |
| Commands: reload, screen on/off, wake, screensaver, reboot (Device Owner), clear cache, toast, TTS, sound, JS, launch app, add Wi-Fi | ✅ |
| Change URL, brightness, kiosk lock/unlock, any setting | ✅ via config sync (applies on next heartbeat) |
| Volume | ⚠️ no cloud command. Done through the optional **LAN bridge** (the device's local REST API `POST /api/volume`) when the server can reach the tablet and REST is on |
| Screenshots | ✅ command + upload |
| APK distribution | ✅ protocol; ⚠️ the real device needs **HTTPS** `PUBLIC_URL` and **Device Owner** |
| App-crash alerts | ⚠️ not reported by the protocol: approximated by "device rebooted / went offline / command failed" |
| GPS | ❌ not sent (by design) |
| Digital signage | ⏭️ out of scope for tonight (heartbeat omits `playlist_version`, device unaffected) |

**Decision:** implement the cloud device protocol (best coverage, no polling of tablets, works through NAT).
Use the local REST API only as an optional per-device "LAN bridge" for volume (and as a read-only fallback).
MQTT is used *outward* (Home Assistant), not to talk to tablets. ADB is not needed.

Clean-room: the closed FreeKiosk Cloud server was not seen; only the MIT app's client code defines the wire
format, which we implement for interoperability. UI, text, naming and design are our own.

## 2. Stack

- **TypeScript on Node 24**, one language end to end.
- **Fastify** (API + device protocol + static SPA), **pg** with hand-written SQL migrations, run on startup.
- **PostgreSQL 17** (boring, reliable, JSONB for configs/telemetry).
- **React + Vite** SPA, hand-written CSS (responsive, mobile first, light/dark), hand-rolled SVG charts.
- Realtime: **Server-Sent Events** (`/api/events`) → the dashboard refetches on change.
- `croner` (scheduler), `nodemailer` (SMTP), `mqtt` (HA), `qrcode` (enrollment QR), `pngjs` (simulator).
- Passwords: Node `crypto.scrypt`. No native modules, so the image builds for amd64 and arm64.
- Sessions: random token in an HttpOnly, SameSite=Lax cookie (Secure when served over HTTPS); DB stores a SHA-256 hash.
- Device keys and API tokens: random 32 bytes, stored as SHA-256.
- Tests: **vitest** against a real Postgres (`TEST_DATABASE_URL`); lint with ESLint + Prettier; `tsc` typecheck.

## 3. Packaging

- `Dockerfile` multi-stage (`node:24-alpine`), one image runs the server (default) or the simulator.
- `docker-compose.yml` (Portainer-pasteable, image only): `app`, `db`; `mosquitto` (profile `mqtt`), `simulator` (profile `sim`).
  `docker-compose.override.yml` adds `build: .` for local use. Named volumes, healthchecks, `restart: unless-stopped`.
- Host port 8095 (free on this machine). Bundled Mosquitto on host port 1884 (1883 is already used here).
- `.env.example` documents every variable.
- GitHub Actions: `ci.yml` (lint, typecheck, tests with a Postgres service, build); `release.yml`
  (on `v*` tags, buildx amd64+arm64 → GHCR).

## 4. Build order (one commit each)

1. Scaffold: repo, config, migrations, auth (first-run setup, login, roles), compose and Docker.
2. Device protocol: enroll/heartbeat/commands/results/screenshot/unenroll, enrollment tokens and QR.
3. Simulator (3+ fake tablets) and protocol tests.
4. Dashboard: device list (live telemetry, thumbnails), device detail, commands, screenshots.
5. History graphs (battery, signal, storage, uptime).
6. Groups and bulk actions.
7. Config profiles (create, assign to device/group, push).
8. APK distribution.
9. Scheduler.
10. Alerts (offline, low battery, reboot/command failure) → SMTP, webhook, ntfy.
11. Users admin (admin/viewer) and API tokens + public REST API.
12. Home Assistant MQTT discovery.
13. LAN bridge (volume), docs, CI, README, NOTES morning summary.
