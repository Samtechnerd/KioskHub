KioskHub 0.3.0, a self-hosted fleet manager for Android kiosk tablets (compatible with the FreeKiosk app). Website: https://kioskhub.sampatton.fyi

- ShellyElevate wall panels (Shelly Wall Display with the ShellyElevate app): added over MQTT, with controls, sensors, a screenshot cover and Home Assistant entities
- Send a file: put any file in the Downloads folder of tablets that run KioskHub Agent
- KioskHub Agent 0.4.0 receives files (Android 10 or later)
- FreeKiosk 2.1.0 settings (pull to refresh, pause page when screen is off) and an Open settings command
- Upload progress bar on the Apps page
- Maintenance mode: one switch shows a full-screen message ("Out of order", or your own text) instead of the kiosk page, for one tablet or a selection, and puts the page back when you turn it off
- Pair KioskHub Agent by scanning a QR code: Pair with QR in KioskHub, Scan pairing QR in the agent, no typing
- KioskHub Agent (kioskhub-agent.apk): taps anywhere, full-screen live view, RTSP stream of the front camera, QR pairing
- Enroll tablets with a QR code, a typed code, ADB, or a factory-reset setup QR (Device Owner)
- Live view with taps, swipes and typing; remote commands, profiles, schedules, APK installs, alerts and history
- Home Assistant MQTT discovery: sensors, switches, sliders and buttons for every tablet

Install: run the server with Docker (image ghcr.io/samtechnerd/kioskhub:0.3.0, amd64 and arm64, see the README). Updating the agent: install kioskhub-agent.apk over the old one; it keeps its code. If Google Play Protect blocks it, pause "Scan apps with Play Protect" while installing.
