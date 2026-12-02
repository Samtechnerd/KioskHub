# REST API

Everything the dashboard does goes through this API, so scripts, Home Assistant `rest_command`s
and other tools can do the same.

## Authentication

Create a token in **Settings & API → API tokens**. Send it as a Bearer token:

```sh
TOKEN=khp_...
curl -H "Authorization: Bearer $TOKEN" https://kiosk.example.com/api/devices
```

A token has a role: **read-only** (`viewer`) or **full control** (`admin`). It never has more rights
than the user who created it. Revoking a token, or deleting its user, stops it at once.

The browser dashboard uses a session cookie instead. Writes made with a session cookie must come from
the same origin (CSRF protection). Token requests are not affected.

Errors are JSON, `{"error": "message"}`, with a 4xx or 5xx status.

## Devices

| Method & path                     | What it does                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/devices`                | All devices: name, group, `online`, `last_seen_at`, latest `telemetry`, screenshot id, pending commands, active alerts.                          |
| `GET /api/devices/:id`            | One device, plus reported config (secrets removed), overrides, the effective config, and sync state.                                             |
| `PATCH /api/devices/:id`          | `{name?, notes?, group_id?, profile_id?, lan_bridge?, lan_address?, thumb_auto?}`. A group or profile change pushes the config. `lan_address` (`host` or `host:port`, `""` to clear) replaces the reported IP for the LAN bridge.                                |
| `PUT /api/devices/:id/overrides`  | `{overrides: {...}}`: per-device app settings layered over its profiles, e.g. `{"general": {"url": "https://…"}}`. Pushed at the next heartbeat. |
| `DELETE /api/devices/:id`         | The device unenrolls at its next heartbeat. `?now=1` forgets it at once (the tablet stays configured).                                           |
| `GET /api/devices/:id/history`    | `?hours=24` (1 to 2160). Telemetry samples (battery, charging, Wi-Fi, storage, memory, uptime, screen, brightness).                              |
| `GET /api/devices/:id/screenshots` | Screenshot list. The image is at `GET /api/screenshots/:sid` (PNG).                                                                             |
| `GET /api/devices/:id/lan/screenshot` | The current screen as an image, straight from the tablet (LAN bridge). Used by the live view. |
| `POST /api/devices/:id/lan/remote` | `{key}` (`up` `down` `left` `right` `select` `back` `home` `menu` `playpause`), `{keyboard}` (a key name such as `enter`, `backspace`, `volumeup`, `a`), `{text}`, `{tap: {x, y}}` or `{scroll: {x, y, dx, dy}}` (fractions of the screen). With KioskHub Agent paired, taps and scrolls act on the whole screen and `{long_press: {x, y}}` and `{global: recents\|notifications\|quick_settings}` work too; without it, taps and scrolls act on the kiosk web page. Admin only. |
| `GET /api/devices/:id/agent` | KioskHub Agent: address, `info` and `status` (app in front, screen, battery…). `PATCH /api/devices/:id` `{agent_key, agent_address?}` pairs it (`agent_key: ""` unpairs). |
| `GET /api/agent-download` | Whether a KioskHub Agent APK is uploaded, its download URL (`/api/v1/agent/download/`, no sign-in) and a QR code. |
| `GET /api/devices/:id/lan/status` | Checks the LAN bridge (the tablet's local REST API).                                                                                             |

## Commands

```sh
# one or more devices
curl -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"type":"set_url","params":{"url":"https://example.com"},"device_ids":["<uuid>"]}' \
  https://kiosk.example.com/api/commands
# a group, or every device
  -d '{"type":"screen_off","group_id":3}'
  -d '{"type":"reload","all":true}'
```

The answer is `{"commands": [{id, device_id, status, …}]}`. Follow progress with
`GET /api/commands?device_id=…` or `?batch_id=…`. A status moves from `pending` to `sent`, then to
`success` or `error`, unless it ends as `expired` or `cancelled`.
`POST /api/commands/:id/cancel` cancels a command that has not been delivered yet.
`GET /api/command-types` lists the command types with their parameters.

| Type                                                                            | Params                     | Notes                                                                    |
| ------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------ |
| `reload`, `screen_on`, `screen_off`, `wake`, `screensaver_on`, `screensaver_off` |                            |                                                                          |
| `screenshot`                                                                    |                            | The image appears in `/api/devices/:id/screenshots`.                     |
| `toast`                                                                         | `message`                  |                                                                          |
| `speak`                                                                         | `text`                     | Text to speech.                                                          |
| `play_sound`                                                                    | `url`                      |                                                                          |
| `audio_stop`, `clear_cache`                                                     |                            |                                                                          |
| `reboot`                                                                        |                            | Needs the app to be Device Owner.                                        |
| `launch_app`                                                                    | `package_name`             |                                                                          |
| `execute_js`                                                                    | `code`                     | Runs in the kiosk web page.                                              |
| `add_wifi_network`                                                              | `ssid`, `password?`        | The password is redacted from the log once delivered.                    |
| `set_url`                                                                       | `url`                      | Config change. Applied at the next heartbeat (≤ 30 s).                   |
| `set_brightness`                                                                | `value` 0–100              | Config change.                                                           |
| `kiosk_lock`, `kiosk_unlock`                                                    |                            | Config change.                                                           |
| `set_pin`                                                                       | `pin` (4–6 digits)         | Config change. Stored encrypted.                                         |
| `push_config`                                                                   |                            | Sends the effective config again.                                        |
| `set_volume`                                                                    | `value` 0–100              | Through the LAN bridge: the server must reach the tablet, REST API on.   |
| `install_apk`                                                                   | `apk_id`                   | Needs Device Owner and an HTTPS `PUBLIC_URL`.                            |

## Fleet

| Path                                                     | Notes                                                                                                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /api/enrollment-tokens`, `DELETE …/:id`        | POST `{label?, max_uses?, hours?, group_id?, profile_id?, provisioning?}` returns `token`, `qr_payload`, `qr_svg`, `adb_command`. With `provisioning: {apk_id \| apk_url + apk_checksum, wifi_ssid?, wifi_password?, wifi_security?, leave_system_apps?}` it also returns `provisioning_payload` and `provisioning_qr_svg` (Android setup-wizard QR, Device Owner). |
| `GET/POST /api/groups`, `PUT/DELETE …/:id`               | `{name, profile_id?}`. `POST /api/groups/:id/members` `{device_ids}` moves devices into the group.                                                        |
| `GET/POST /api/profiles`, `PUT/DELETE …/:id`             | `{name, description?, config: {...partial app settings}, pin?}`. `pin`: omit to keep, `""` to clear. `POST /api/profiles/from-device/:deviceId` copies a device. |
| `GET/POST /api/apks`, `DELETE …/:id`, `GET …/:id/installs` | Upload as multipart `file`. Package and version are read from the APK.                                                                                 |
| `GET/POST /api/schedules`, `PUT/DELETE …/:id`            | `{name, cron, timezone, target_type: all\|group\|device, target_id, action, params, enabled}`. `POST …/:id/run` runs it now. `POST /api/schedules/preview` `{cron, timezone}` returns the next runs. |
| `GET /api/alerts`                                        | `?state=firing\|resolved`.                                                                                                                               |
| `GET/POST /api/alert-rules`, `PUT/DELETE …/:id`          | `{name, kind: offline\|low_battery\|storage_low\|rebooted\|command_failed, threshold?, group_id?, channel_ids, enabled}`.                                 |
| `GET/POST /api/alert-channels`, `PUT/DELETE …/:id`, `POST …/:id/test` | `type: email` (`to`), `webhook` (`url`, `secret?` for HMAC), `ntfy` (`url`, `token?`).                                                       |
| `GET /api/activity`                                      | `?device_id=&limit=`; `?format=csv` downloads a CSV.                                                                                                     |
| `GET /api/users` …, `GET/POST/DELETE /api/tokens`        | Admin only (tokens: your own).                                                                                                                           |
| `GET /api/info`, `GET /api/health`                       | Server info, health check (no auth).                                                                                                                     |
| `GET /api/events`                                        | Server-Sent Events: `device`, `command`, `screenshot`, `alert`, `activity`, `device_removed`.                                                            |

## Webhook payload

```json
{
  "source": "kioskhub",
  "kind": "offline",
  "severity": "warning",
  "title": "Lobby tablet is offline",
  "message": "No heartbeat for 6 min",
  "device": { "id": "…", "name": "Lobby tablet" },
  "url": "https://kiosk.example.com/devices/…",
  "timestamp": "2026-12-02T01:00:00.000Z"
}
```

With a secret set, the `X-KioskHub-Signature` header is `sha256=<hex HMAC-SHA256 of the raw body>`.

## Home Assistant

MQTT discovery is the easiest route: see the README. For REST, for example:

```yaml
rest_command:
  lobby_tablet_reload:
    url: https://kiosk.example.com/api/commands
    method: POST
    headers:
      Authorization: !secret kioskhub_token
    content_type: application/json
    payload: '{"type":"reload","device_ids":["<uuid>"]}'
```

(`kioskhub_token: "Bearer khp_…"` goes in `secrets.yaml`.)

## Device protocol

`/api/v1/...` is the device side. The FreeKiosk app speaks it; see [ARCHITECTURE.md](ARCHITECTURE.md).

## Maintenance mode

`POST /api/maintenance` (admin) `{ on: boolean, message?: string, device_ids?: [...], group_id?: n, all?: true }`

While on, the kiosk shows `message` (default "Under maintenance", up to 200 characters) full screen instead of its
page: KioskHub pushes `general.url` = `<PUBLIC_URL>/api/v1/kiosk-message/#<message>` (with `displayMode: webview`,
URL rotation, URL planner and dashboard mode off). It is part of the configuration, so it survives restarts. Turning
it off pushes back the page settings the device reported before, until the device has applied them. Device lists and
`GET /api/devices/:id` carry `maintenance: { message, since, by } | null`.

`GET /api/v1/kiosk-message/` is the public, self-contained message page (the text is read from the URL fragment).

## Pairing KioskHub Agent by QR code

`POST /api/devices/:id/agent/pair-qr` (admin) returns `{ url, qr_svg, expires_at }`: a one-time link
`<PUBLIC_URL>/api/v1/agent/pair/?t=<token>`, valid 10 minutes (kept in memory, so a restart forgets it).
The agent app scans it and posts `{ t, code, port?, version? }` to that link (public, rate-limited, one use); KioskHub
stores the code like a typed one and sends a live `agent_paired` event so the dashboard can close the QR.
