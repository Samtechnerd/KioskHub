# KioskHub

**Self-hosted fleet management for Android kiosk tablets.** Compatible with the [FreeKiosk](https://github.com/RushB-fr/freekiosk) app.

Enroll your tablets with a QR code and see them all live on one dashboard, on a computer or a phone. You can
change the URL they show, send commands, take screenshots, push settings to whole groups, install APKs,
schedule actions and get alerts. Home Assistant picks every tablet up by itself over MQTT. It all runs in Docker
on your own machine: no cloud account and no per-device fee.

> KioskHub is an independent project. It is not affiliated with or endorsed by the FreeKiosk authors.
> It talks to the app through the cloud-management protocol the app already has. Nothing on the tablet is modified.

![Devices](docs/screenshots/devices.png)

| Live view                                 | History                                           | Phone                                                      |
| ----------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| ![Live view](docs/screenshots/device-live.png) | ![History](docs/screenshots/device-history.png)   | <img src="docs/screenshots/devices-mobile.png" width="220"> |

_Screenshots show the built-in simulator, not real tablets._

## Features

- **Enrollment**: a QR code to scan from the app's Cloud Management screen, or a code to type, or one ADB
  command. Tokens can be single-use or reusable, can expire, and can pre-assign a group or profile.
- **Factory-reset setup QR**: scanned from Android's setup wizard, it installs FreeKiosk as **Device Owner**,
  optionally joins Wi-Fi, and enrolls the tablet. No ADB needed.
- **Live device list**: online/offline, battery and charging, Wi-Fi signal, current URL, screen state,
  storage, memory, uptime and app version, updated as heartbeats arrive.
- **Remote commands** on one device, a selection, a group or the whole fleet. Reload, change URL, screen
  on/off, wake, brightness, volume*, open settings*, message, text to speech, play sound, run JavaScript, launch an app,
  add Wi-Fi, lock/unlock kiosk mode, set PIN, reboot**, clear cache.
- **Live view and remote**: a near-live picture of the screen (up to 2 frames/s). Click it to tap, drag or use
  the wheel to scroll, plus remote keys (arrows, OK, back, home) and typing, through the tablet's local REST API
  on the LAN*. Taps work inside the kiosk web page; the app's own screens and Android dialogs take keys only.
- **KioskHub Agent** (optional companion app, [agent/](agent/README.md)): taps anywhere on the screen, swipes,
  long press, recent apps, notifications, full-screen live view with Android dialogs, and a few extra facts
  (the app in front, battery temperature), plus an **RTSP stream of the front camera** for Home Assistant,
  Frigate or VLC. Install it from a QR code in the device settings.
- **Screenshots** on demand, plus optional automatic thumbnails.
- **History graphs** of battery, Wi-Fi, storage, memory, uptime and brightness (6 h to 30 days).
- **Groups and bulk actions.**
- **Configuration profiles**: a set of app settings and an optional PIN, applied to groups or devices. The
  layering is group profile, then device profile, then per-device overrides. Edits are pushed automatically.
- **APK distribution**: upload once and install on devices or groups, with per-device install status**.
- **Scheduler**: e.g. screens off at 23:00 on weekdays, reload every morning. Simple mode or cron, with time zones.
- **Alerts**: device offline, low battery, low storage, restarted, command failed. Delivered by email
  (SMTP), webhook (optionally HMAC-signed) or [ntfy](https://ntfy.sh), and shown on the dashboard.
- **Users**: admins and read-only viewers. **API tokens** for scripts.
- **Home Assistant**: MQTT discovery creates sensors, switches, sliders and buttons for every tablet.
  There is also a REST API ([docs/API.md](docs/API.md)).
- **Activity log** with CSV export.
- **Simulator**: fake tablets to try everything without hardware.

\* Volume and live view have no cloud equivalent in the app. KioskHub uses the tablet's local REST API for them,
when it is enabled on the tablet and the server can reach the tablet on the LAN ("LAN bridge").
\*\* Reboot and APK installs need FreeKiosk to be **Device Owner**. APK installs also need KioskHub served
over **HTTPS**; this is an Android/app rule.

## Quick start

You need Docker with the Compose plugin.

```sh
git clone https://github.com/Samtechnerd/KioskHub.git kioskhub && cd kioskhub
cp .env.example .env
# Edit .env: set POSTGRES_PASSWORD, APP_SECRET (openssl rand -hex 32), and PUBLIC_URL to an address
# the tablets can reach, e.g. http://192.168.1.10:8095
docker compose up -d
```

Open `http://<server>:8095` and create the admin account. Then click **Add device**.

Try it without tablets: set `BOOTSTRAP_ENROLL_TOKEN` to any string in `.env`, then run:

```sh
docker compose --profile sim up -d     # 4 fake tablets (SIM_DEVICES)
```

### Portainer

In **Stacks → Add stack → Web editor**, paste [`docker-compose.yml`](docker-compose.yml). Add `POSTGRES_PASSWORD`, `APP_SECRET` and `PUBLIC_URL` under
_Environment variables_, then deploy. The file only pulls images and keeps data in named volumes
(`kioskhub-data`, `kioskhub-db`).

### Optional parts

| Compose profile | What it adds                                                                                                   |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| `mqtt`          | A Mosquitto broker on host port `1884` (`MQTT_HOST_PORT`). Not needed if Home Assistant already has a broker: set `MQTT_URL` to it. |
| `sim`           | The simulator. Needs `BOOTSTRAP_ENROLL_TOKEN`.                                                                  |

```sh
docker compose --profile mqtt --profile sim up -d
```

### HTTPS

Put KioskHub behind your usual reverse proxy (Caddy, Traefik, Nginx Proxy Manager, …) and set `PUBLIC_URL` to
its `https://` address. Session cookies then get the `Secure` flag, and APK installs start working.

## Enrolling a tablet

1. On the tablet, install FreeKiosk **2.0.0 or later** and open its settings (PIN), then **Advanced → Cloud Management**.
2. In KioskHub, click **Add device**. A QR code and a code appear.
3. Scan the QR code with the app's scanner, which fills in the server URL and the token. You can also type both.
   Tap **Enroll**.

   **Note:** the app resets its own local settings when it enrolls, as it does with any server. Set them again
   from KioskHub afterwards, for example with a profile.

**New or factory-reset tablet (Device Owner):** upload the FreeKiosk release APK in **Apps (APK)**, then in
**Add device** tick _Also make a factory-reset setup QR_. On the tablet's first setup screen, tap the same spot
6 times to open the QR reader and scan the code. Android installs FreeKiosk as Device Owner, and it enrolls
itself. Device Owner is needed for reboot, true screen-off and silent APK installs.

ADB (the device must have the app installed; the PIN is the app's current PIN):

```sh
adb shell am start -n com.freekiosk/.MainActivity \
  --es pin "1234" --es cloud_url "https://kiosk.example.com" --es cloud_token "ABCD-EFGH-JKLM-NPQR"
```

The dashboard's **Add device** dialog shows this command with your values filled in.

## Compatible app versions

| FreeKiosk version          | Status                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| 2.1.0-beta.4               | Tested with the real app on an Android 14 emulator: enroll, heartbeat, toast, set URL, screenshot. |
| 2.0.0-beta.1 – 2.1.0-beta.x | Should work: the cloud client and its protocol are present from 2.0.0-beta.1.             |
| 1.x                        | No cloud client. Not supported.                                                            |

No physical tablet has been tested yet. Reports are welcome.

## Home Assistant

Set `MQTT_URL` (and `MQTT_USERNAME` / `MQTT_PASSWORD`) to the broker Home Assistant uses. Each tablet then
appears as a device with these entities:

- sensors: battery, Wi-Fi signal, free storage, free memory, uptime, last seen, current URL, IP address, app version;
- binary sensors: online, charging;
- switches: screen, kiosk lock;
- numbers: brightness, volume;
- a text entity for the URL;
- buttons: reload, screenshot, wake, clear cache, reboot.

For other automations, use the REST API with a token from **Settings & API** (see [docs/API.md](docs/API.md)).

## Configuration

Everything is set with environment variables. Each one is documented in [`.env.example`](.env.example).

Data: the database is in the `kioskhub-db` volume; screenshots and APKs are in `kioskhub-data`. Back both up.
Keep `APP_SECRET` too, because secrets stored by KioskHub (PINs, REST keys, webhook secrets) are encrypted with it.

## Development

```sh
npm install && npm --prefix web install
docker compose up -d db                     # Postgres on 127.0.0.1:55432 (docker-compose.override.yml)
DATABASE_URL=postgres://kioskhub:<pw>@127.0.0.1:55432/kioskhub DATA_DIR=./data PORT=18095 npm run dev
npm --prefix web run dev                    # dashboard with hot reload (proxies /api to :18095)
SIM_SERVER_URL=http://127.0.0.1:18095 SIM_ENROLL_TOKEN=<token> npm run sim

TEST_DATABASE_URL=postgres://…/kioskhub_test npm test   # the database is wiped
npm run lint && npm run typecheck
```

`docker compose build` builds the image locally, through the override file.
The name "KioskHub" is defined once, in `src/shared/brand.ts`.
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it works.

Tagging `v*` builds a multi-arch image (amd64, arm64) and publishes it to GHCR (`.github/workflows/release.yml`).

## License

MIT. See [LICENSE](LICENSE). FreeKiosk is a separate project by its authors, also MIT-licensed. "FreeKiosk" is
their name and is used here only to say what this is compatible with.

## Project website

`website/` holds the showcase site (static HTML, no build step, no external requests). GitHub Pages publishes
`website/public` on every push to `main` (`.github/workflows/pages.yml`). To preview it locally:
`docker compose -f website/docker-compose.yml up -d` (port 8096, override with `SITE_PORT`).
`scripts/site-shots.mjs` retakes its screenshots from a running KioskHub.

## ShellyElevate wall panels

Shelly Wall Displays running [ShellyElevate](https://github.com/RapierXbox/ShellyElevate) can be added next to your tablets. They are controlled over MQTT: online status, sensors, wake, sleep, reload, reboot and brightness. Screenshots, maintenance mode, APK installs and changing the dashboard page are not supported for them.

1. Set `MQTT_URL=mqtt://mosquitto:1883`, `MQTT_USERNAME` and `MQTT_PASSWORD` in `.env`, then `docker compose --profile mqtt up -d`.
2. On the panel: ShellyElevate settings → Home Assistant → MQTT. Broker `tcp://<this server>`, port `1884`, and the same username and password.
3. In KioskHub: Devices → **Add Shelly panel**.
