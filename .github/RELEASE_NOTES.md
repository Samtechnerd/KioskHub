First public release of KioskHub, a self-hosted fleet manager for Android kiosk tablets (compatible with the FreeKiosk app). Website: https://kioskhub.sampatton.fyi

- Enroll tablets with a QR code, a typed code, ADB, or a factory-reset setup QR (Device Owner)
- Live device list: battery, Wi-Fi, URL, screen, storage, memory, uptime, live screenshots
- Live view with taps, swipes and typing from the browser
- Remote commands, configuration profiles, scheduled commands and APK installs to groups
- Alerts by email, signed webhook or ntfy; history graphs; activity log; users and API tokens
- Home Assistant MQTT discovery: sensors, switches, sliders and buttons for every tablet
- KioskHub Agent (kioskhub-agent.apk): taps anywhere, full-screen live view, RTSP stream of the front camera

Install: run the server with Docker (image ghcr.io/samtechnerd/kioskhub:0.1.0, amd64 and arm64, see the README), then install kioskhub-agent.apk on tablets only if you want the extras.
