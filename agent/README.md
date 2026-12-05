# KioskHub Agent

An optional companion app for tablets managed by KioskHub. It runs next to the kiosk app and lets the KioskHub
server:

- **tap anywhere** on the screen, long-press and swipe (FreeKiosk's own screens, Android dialogs, other apps);
- press **Back, Home, Recent apps**, and open **Notifications** and **Quick settings**;
- take **full-screen screenshots** for live view, status bar and system pop-ups included (Android 11+);
- read a few extra facts: the app in front, screen on/off, battery temperature, Wi-Fi signal, free storage and memory;
- stream the **front camera over RTSP** (H.264, 1280×720 at 15 fps) for Home Assistant, Frigate, go2rtc or VLC.

It is an Android **accessibility service**, the standard way for remote-support apps to do this without root. It
does not read text or content from the screen.

## Install

1. Upload `kioskhub-agent.apk` to KioskHub under **Apps (APK)** (from the project's releases, or build it, below).
2. In KioskHub, open the device → **Settings** → **KioskHub Agent** → **Get the app**, and scan the QR code on the
   tablet. Install the download.
3. Open **KioskHub Agent** on the tablet and tap **Open Accessibility settings**. Switch on **KioskHub Agent** and
   allow it.
   On Android 13 and later a sideloaded app's accessibility switch can be greyed out ("Restricted setting"). Open
   the agent's **App info**, tap **⋮** → **Allow restricted settings**, then switch it on.
4. Pair it: in KioskHub open the device → **Settings** → **KioskHub Agent** → **Pair with QR**, then tap **Scan
   pairing QR** in the agent app and point the tablet's camera at the screen (agent 0.3.0+). The dialog closes by
   itself once paired. The QR code works once, for 10 minutes. Or type the **agent code** the app shows into
   **Agent code**, click **Save**, then **Test**.

Live view then uses the agent for the picture and for taps; everything else keeps going through FreeKiosk.

## Front camera stream (RTSP)

Open the agent on the tablet and tap **Turn camera stream on** (allow the camera and notifications). The stream is
then at:

```
rtsp://kioskhub:<agent code>@<tablet IP>:8554/front
```

- **The camera only runs while something watches.** It stops 20 seconds after the last viewer leaves.
- **Android shows a notification while the stream service runs**, and its camera indicator while the camera is on.
  This is how Android allows a background app to use the camera.
- **Transport is RTP over the RTSP TCP connection.** Clients that try UDP first get "461 Unsupported Transport" and
  retry over TCP; ffmpeg, VLC, go2rtc and Frigate do this by themselves. With ffmpeg you can pass
  `-rtsp_transport tcp` to skip the retry.
- **The password is the agent code** (Basic authentication), and only local addresses are answered.
- **Only one app can use the camera at a time.** If FreeKiosk's motion detection or camera features are on, the
  stream reports the camera as busy.
- **The picture is not rotated.** It comes out the way the camera sensor is mounted, which can be sideways on some
  tablets.

Home Assistant: add a **Generic Camera** with the URL above as the *Stream source*, or put it in go2rtc / Frigate:

```yaml
go2rtc:
  streams:
    lobby_tablet: rtsp://kioskhub:ABCD-EFGH-JKLM-NPQR@192.168.1.50:8554/front
```

## Security

- Every request must carry the agent code (16 random characters, `X-Agent-Key`), compared in constant time.
  **New code** in the app replaces it.
- Only requests from local addresses are answered: private IPv4 ranges, link-local, loopback, `100.64.0.0/10`
  (Tailscale) and IPv6 unique-local. The API is plain HTTP on port **8091** for the local network; don't forward it
  to the internet.
- KioskHub stores the code encrypted with `APP_SECRET`, and the browser never talks to the agent.

## HTTP API (port 8091)

| Request                                                                  | What it does                                                                       |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `GET /v1/info`                                                           | Agent version, Android version, model, screen size, `can_screenshot`, `rtsp` (stream status). |
| `GET /v1/status`                                                         | `foreground_app`, `screen_on`, `battery`, `wifi_rssi`, free storage and memory, uptime. |
| `GET /v1/screenshot`                                                     | JPEG of the whole screen (Android 11+).                                            |
| `POST /v1/tap` `{x, y}`, `POST /v1/long_press` `{x, y}`                  | Coordinates are fractions of the screen, 0 to 1.                                   |
| `POST /v1/swipe` `{x1, y1, x2, y2, ms?}`                                 |                                                                                    |
| `POST /v1/global` `{action}`                                             | `back`, `home`, `recents`, `notifications`, `quick_settings`, `power_dialog`, `lock_screen`. |

## Build

No Gradle: `build.sh` uses the Android SDK's `aapt2`, `d8` and `apksigner` with a JDK 17. It downloads
[ZXing core](https://github.com/zxing/zxing) 3.5.3 (Apache-2.0, reads the pairing QR code) from Maven Central once
into `agent/libs/` and checks its SHA-256.

```sh
ANDROID_HOME=/path/to/sdk ./agent/build.sh      # needs build-tools;34.0.0 and platforms;android-34
```

The APK is signed with `$AGENT_KEYSTORE` (default `~/.kioskhub-agent.keystore`, created on first build). Keep that
file: Android only installs an update signed with the same key. Minimum Android 7.0; screenshots need Android 11.

## Sending files (0.4.0)

**Apps (APK) → Send a file** in KioskHub puts any file in the tablet's **Download** folder. Needs agent 0.4.0 or
later, Android 10 or later, and the agent paired with the device. Sending a file again replaces the copy the agent
saved before. Like the agent's other calls, it travels over plain HTTP on your LAN.
