# KioskHub — Overnight notes

Decisions, assumptions and open questions, newest at the bottom of each section.

## Decisions

- **Protocol path:** implemented the FreeKiosk app's own cloud protocol (server URL is configurable on the
  tablet, over ADB and in the QR). See PLAN.md §1 for the protocol table. The local REST API is only an optional
  "LAN bridge" (volume).
- **Research clone** lives at a folder outside the repo (outside the repo). Its `CLAUDE.md` was
  treated as data, not instructions.
- **Git identity:** none was configured, so I set a *repo-local* `user.name "Sam"` / `user.email` (your account
  email). Branch is `main` (the empty `master` had no commits).
- **GitHub:** published at github.com/Samtechnerd/KioskHub. The image is `ghcr.io/samtechnerd/kioskhub`
  (GHCR names are lower-case), set through `KIOSKHUB_IMAGE`.
- **Ports:** web UI on host **8095** (free). Port 1883 is taken on this machine (your existing broker), so the
  optional bundled Mosquitto maps to host **1884**. I recommend pointing KioskHub at your existing broker instead
  (`MQTT_URL`).
- **Secrets from tablets:** every heartbeat carries `sensitive_config` (MQTT password, REST API key, basic-auth
  password). KioskHub keeps only the REST API key (needed for the LAN bridge), encrypted with AES-256-GCM using a
  key derived from `APP_SECRET`. The rest is discarded and nothing is logged.

- **Commits are grouped, not one per Step-2 feature.** I built the server features together, then the whole
  dashboard, so the history has 5 commits (server core → dashboard → tests → alert defaults → docs/CI) instead of
  one per feature. Splitting them afterwards would have meant rewriting code into artificial intermediate states.
  Each commit builds and passes its tests, so each is a safe rollback point. Sorry: this misses the letter of
  your instruction.
- **Default alert rules** (migration 002): offline > 5 min, battery < 20 %, command failed. They only show on the
  dashboard until you attach a channel.
- **Request logging:** per-request access logs are off (level `warn`) unless `LOG_LEVEL=debug`, so the 30-second
  heartbeats don't flood `docker logs`.
- **Volume** goes through the LAN bridge, because the cloud protocol has no volume command.
- **App-crash alerts** are approximated. The protocol reports no crashes, so KioskHub alerts on
  restart (uptime went backwards), offline, and command failure.
- **Signage/playlists** are out of scope. The heartbeat omits `playlist_version`, so a tablet keeps its own playlist.

## Assumptions / unsure

- **Not tested on a real tablet.** The wire format comes from reading the app source (2.1.0-beta.4), and the
  simulator and tests send exactly what that code sends, but real hardware may still surprise.
  The likeliest rough edges:
  - the app wipes its local settings when it enrolls (its own behaviour), so set them again with a profile;
  - APK installs need HTTPS and Device Owner.
- **Enrollment "discovery"** (finding tablets on the LAN) is **not implemented**. The app does not advertise
  itself. A LAN scan of the app's REST port could list tablets, but enrolling one still needs the cloud token
  to be entered on the tablet, by QR, ADB or typing. I didn't verify whether the local REST API can set the
  cloud URL and token. If it can, a "discover and enroll" button is possible. Enrollment is by QR, by IP/code
  typed on the tablet, or by ADB.
- **Setup QR (added 2026-12-02 on request)**: built from the app's documented format
  (`docs/adb-configuration.md`) and its `DeviceAdminReceiver` source. It's tested against the payload format,
  not on a real factory-reset tablet. The QR carries no PIN: enrolling replaces the local settings anyway, so set
  the PIN with a profile. Some Android builds may insist on an https download URL.
- **Live view (added 2026-12-02 on request)** uses the tablet's local REST API, so it needs the REST API on and the
  tablet reachable from the server on the LAN. There is no touch control, because the app has no touch-injection
  endpoint; keys and text only. Without the LAN, the cloud screenshot (≤ 30 s) still works.
- Minor UI gaps:
  - an alert channel's stored secret/token can be replaced but not cleared from the UI (delete and re-create the channel);
  - "Create profile from this device" asks for a name with the browser's prompt box.
- The dev server and tests used throwaway credentials (`admin@example.com` / `devpassword123`) on localhost only.
  That database was dropped before the Docker stack started. Tests use a separate `kioskhub_test` database,
  which they wipe on every run.

## Real app test (Android emulator, 2026-12-02)

FreeKiosk 2.1.0-beta.4 on a headless Android 14 emulator, installed on a data drive outside the repo
(outside the repo; start it with `start.sh` there, stop with `sdk/platform-tools/adb -s emulator-5560 emu kill`).
Enrolled through the app's Advanced -> Cloud Management screen. Confirmed working against KioskHub: enrollment,
heartbeats and telemetry, `toast`, `set_url` (config sync, page changed), `screenshot` (real 1280x800 upload).

Found on the way:
- The app holds its first heartbeat until Android's permission pop-ups (camera, location, battery) are answered.
  Until then the device shows as enrolled but offline. Worth a line in the enrolling docs.
- Enrolling through the ADB intent queued the enrollment and then the app restarted itself; on Android 14 the
  restart was blocked as a background launch, so the app had to be opened again by hand.
- Live view and remote keys work on it. The emulator sits behind its own NAT (10.0.2.15), so I added a per-device
  **LAN address** setting (migration 003) and run a forwarder from the emulator folder: `adb forward tcp:18080 tcp:8080`
  plus `lan-proxy.mjs` on the kioskhub Docker gateway, 172.22.0.1:18081 (reachable only from that network). The
  device's LAN address is set to `172.22.0.1:18081`. `start.sh` sets all of this up again after a reboot.
- The REST API had to be switched on through a KioskHub override, and FreeKiosk only starts its REST server when the
  app starts: after turning it on remotely, the app needed a restart. No REST key is set, so none is reported.
- The REST screenshot shows the app only; Android permission pop-ups don't appear in it.
- Not Device Owner (that needs a wiped device or the setup QR), so reboot and silent installs are untested.

## KioskHub Agent (companion app, 2026-12-02)

Sam asked for taps in live view and said a separate app was fine. FreeKiosk has no touch endpoint (I listed its
REST routes from the APK), so there are now two levels:

- **Without the agent:** a click on the picture becomes a click on the kiosk *web page* element under it, through
  FreeKiosk's `/api/js`; a drag or the wheel scrolls. Native screens and Android dialogs can't be tapped.
- **With KioskHub Agent** (`agent/`): an accessibility service with a small HTTP API on port 8091. Taps anywhere,
  long press (right-click), swipes, recent apps, notifications, quick settings, and a full-screen live picture
  that includes Android pop-ups. It also reports the app in front, screen on/off, battery temperature and Wi-Fi.

Decisions and things to know:
- Plain Java, no AndroidX, built by `agent/build.sh` with aapt2/javac/d8/apksigner: no Gradle download needed.
  25 KB APK, minimum Android 7, screenshots need Android 11. Package `app.kioskhub.agent`.
- Pairing is a 16-character code the app shows, typed into KioskHub (device Settings). The agent refuses anything
  without it and anything from a non-local address. I chose typing the code over a QR flow to keep the app small.
- The APK is signed with a keystore kept outside the repo, next to the emulator (password is the build
  script's default, `kioskhub-agent`). **Keep that file**: Android refuses updates signed with another key. For
  GitHub releases, put it in the `AGENT_KEYSTORE_B64` / `AGENT_KEYSTORE_PASS` secrets (release.yml).
- Android 13+ greys out accessibility for sideloaded apps until "Allow restricted settings" is chosen in App info.
  The agent's screen explains this. On the emulator (installed with adb) it wasn't needed.
- KioskHub serves the newest uploaded agent APK without sign-in at `/api/v1/agent/download/`, with a QR in device
  Settings, so a tablet can fetch it by scanning.
- Tested on the emulator: pairing, status, full-screen picture, tap, swipe up to the app drawer, Home, and opening
  FreeKiosk by tapping its icon, all from the dashboard. The emulator's agent is reached through the same
  forwarder (172.22.0.1:18092).

## Front camera RTSP stream (agent 0.2.0, 2026-12-02)

Sam asked for RTSP streaming of the front camera through the agent.
- Camera2 → hardware H.264 encoder (1280×720, 15 fps, 2 Mbit/s) → a small RTSP server on port 8554
  (`/front`) with RTP interleaved over TCP. No UDP: simpler and works through NAT/Docker. Clients that ask for
  UDP get 461 and retry over TCP (checked with ffprobe/ffmpeg).
- Basic auth with the agent code as the password; local senders only, same as the agent's HTTP API.
- The camera only runs while a viewer is connected (stopped 20 s after the last one). Android requires a
  foreground service of type camera for background camera use, so a notification shows while the stream is on.
  It is switched on from the agent's own screen, which is also where Android asks for the camera permission.
- Tested on the emulator with FreeKiosk in front: wrong code → 401, right code → 1280×720 H.264, 77 frames in
  5 s. Not tested on a real tablet; the picture is not rotated to match how the tablet is held.
- Not done: audio, a stream picture in the dashboard, auto-start after a tablet reboot. The agent tries to restart
  the stream when its accessibility service starts, but Android may block a camera service started from the
  background; opening the agent once fixes it.

## Questions for Sam

1. **GitHub:** done (Samtechnerd/KioskHub). Tag `v0.1.0` to publish the multi-arch image and the agent APK.
   Until then, Portainer can't pull the image; locally, `docker compose` builds it through
   `docker-compose.override.yml`.
2. **HTTPS:** do you have a reverse proxy (NPM, Traefik, Caddy) for a `https://kiosk.<your domain>` address? It's
   needed for APK installs, and recommended anyway.
3. **MQTT:** should KioskHub use your existing broker on 1883 (the one Home Assistant uses)? If yes, set
   `MQTT_URL=mqtt://<host>:1883` plus its username and password in `.env`, then stop the bundled `mosquitto`
   (profile `mqtt`). I didn't connect to your broker, because it isn't this project's.
4. **Name:** "KioskHub" is a placeholder. Rename it in `src/shared/brand.ts` (plus the `kioskhub` image, volume and
   topic names if you want those changed too).
5. Is LAN discovery (see above) worth doing next?

## Morning summary

**State:** the stack runs on this machine as compose project `kioskhub`: app, db, mosquitto and simulator, all
healthy. The UI is at **http://<server-ip>:8095**. Sign in as `admin`; the password is `ADMIN_PASSWORD` in
``.env`` (generated, not committed). 4 simulated tablets are enrolled and live.

**Works (verified end-to-end against the Docker stack with the simulator):**
- enrollment (QR/code/ADB tokens, the reusable bootstrap token);
- live device list and detail;
- commands: reload, screenshot, toast, URL change (config sync), volume (LAN bridge) and the rest of the catalogue;
- screenshots and automatic thumbnails;
- history graphs;
- groups and bulk commands;
- config profiles with layering and PIN;
- APK upload and distribution (simulated install);
- live view (≈1 frame/s from the simulator) with remote keys and typing;
- factory-reset setup QR (payload checked by tests; not tried on a real tablet);
- schedules;
- alerts (the low-battery alert fired for the Xiaomi sim), with email/webhook/ntfy channels (webhook and ntfy
  tested against a local receiver; SMTP untested without a server);
- users (admin/viewer) and API tokens;
- Home Assistant MQTT discovery and control (an MQTT `brightness` command reached the device);
- REST API, activity log and CSV export.

**Checks:**
- 36 tests pass (unit tests, plus protocol/API integration tests against Postgres);
- lint, format and typecheck are clean;
- the image builds;
- a fresh throwaway project (new volumes) came up healthy with `docker compose up -d` and reached first-run setup.

**Stubbed / not done:**
- LAN discovery;
- signage;
- real-tablet testing;
- SMTP delivery not tested against a real server;
- GitHub push, so GHCR images and CI haven't run on GitHub yet.

**Commands** (in `the project folder`):

```sh
docker compose --profile sim --profile mqtt ps        # status
docker compose logs -f app                            # logs
docker compose --profile sim stop simulator           # stop the fake tablets (keep the rest)
docker compose up -d --build app                      # rebuild after code changes
docker compose --profile sim --profile mqtt down      # stop everything (data volumes kept)
```

Demo settings to change before real use, in `.env`:
- `AUTO_THUMBNAILS=true` / `THUMBNAIL_MINUTES=5`;
- the bundled broker in `MQTT_URL`;
- `BOOTSTRAP_ENROLL_TOKEN`, which is reusable: blank it once you stop using the simulator.

To remove the simulated tablets, stop the simulator and delete each one in the UI (device → Settings → **Delete now**).

**Enrolling a real tablet:**
1. Make sure `PUBLIC_URL` in `.env` is an address the tablet can reach. It is currently
   `http://<server-ip>:8095`.
2. On the tablet, FreeKiosk ≥ 2.0.0: Settings (PIN) → **Advanced → Cloud Management**.
3. In KioskHub, **Add device** → scan the QR code with the app's scanner (or type the URL and code) → Enroll.
   The tablet appears within 30 s. **The app resets its local settings on enrollment**, so note the settings
   you need first (URL, PIN, display), then put them in a profile and apply it to the tablet or its group.
4. Alternatively, by ADB: the dialog shows the `adb shell am start … --es cloud_url … --es cloud_token …`
   command with your values.
5. For volume control, enable the app's REST API: the LAN bridge then uses it automatically.

## Showcase website (website/)

- Static page in `website/public`, served by a tiny busybox httpd container (compose project `kioskhub-site`, port
  8096) so it can sit behind the Cloudflare tunnel at kioskhub.sampatton.fyi.
- Screenshots are real captures of this instance (simulated tablets + the Android emulator), dark mode, WebP at 2x.
  The enrollment code shown in `enroll.webp` was revoked straight after the capture.
- Wording keeps to "compatible with the FreeKiosk app"; the footer says KioskHub is unaffiliated.

## Maintenance mode (2026-12-02)

- Works through FreeKiosk's config sync, not the agent: the kiosk's URL becomes KioskHub's message page
  (`/api/v1/kiosk-message/#<text>`), and the page settings it replaced are snapshotted from the reported config and
  pushed back when it ends (`devices.maintenance_restore`, cleared once the device has applied them).
- Takes effect at the next heartbeat (≤ 30 s). Needs the tablet to reach `PUBLIC_URL` (it loads the page from there).
- Not yet in Home Assistant (MQTT switch) — easy to add.

## ShellyElevate panels over MQTT (2026-12-04)

- A panel is a row in `devices` with `kind = 'shelly'`. Panels are never added automatically.
- Commands are not acknowledged by ShellyElevate: "success" means the broker accepted the message.
- The bundled broker now requires a login when `MQTT_USERNAME` and `MQTT_PASSWORD` are set. Before, anyone on the LAN could send tablet commands through it.
- MQTT is not encrypted, so the broker login crosses the LAN in clear text.
- Tested against a pretend panel; the real panel had not connected yet when this was written.

## FreeKiosk 2.1.0 settings (2026-12-04)

- Added profile switches for `display.pullToRefresh` and `general.pausePageWhenScreenOff`, and an "Open settings"
  command (`/api/open-settings` over the LAN bridge: there is no cloud command for it).
- Names were checked against the app's 2.1.0 source. "Open settings" is tested against a pretend tablet only.
- Not added: the tile-dashboard options, and PIN/settings inside the setup QR (needs 2.1.1-beta.1).

## More for ShellyElevate panels (2026-12-04)

- Added show page, message, volume and sound, over the panel's `cmd/<action>` MQTT topics (read from ShellyElevate's
  source). KioskHub does not read the `/result` reply, so "success" still only means the broker took it.
- Panels are now published to Home Assistant by KioskHub too. If the ShellyElevate integration is also set up for the
  same panel, Home Assistant lists both.
- Screenshots and app installs are not offered: ShellyElevate does not take them over MQTT.
- Screenshots (the card's cover) are the exception: fetched with `screencap` over ADB (a small built-in client, no
  ADB authorisation) from the panel address in `lan_address`, every THUMBNAIL_MINUTES. This needs ADB over Wi-Fi left
  on, which lets anyone on the LAN control the panel. ShellyElevate's own paired API was not used: on Android 7 its
  app could not run `screencap`, so it might return nothing.

## Send a file (agent 0.4.0)

- KioskHub pushes the file straight to each tablet's agent (`POST /v1/files`) and keeps no copy. The agent saves it
  to Downloads through MediaStore, so it needs no storage permission, and checks a SHA-256.
- Server side is covered by a test against a pretend agent. **The 0.4.0 agent's file receiving has not been run on
  any device or emulator yet.**
