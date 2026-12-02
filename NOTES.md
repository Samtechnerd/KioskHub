# KioskHub — Overnight notes

Decisions, assumptions and open questions, newest at the bottom of each section.

## Decisions

- **Protocol path:** implemented the FreeKiosk app's own cloud protocol (server URL is configurable on the
  tablet, over ADB and in the QR). See PLAN.md §1 for the protocol table. The local REST API is only an optional
  "LAN bridge" (volume).
- **Research clone** lives at `/home/sam/kioskhub-research/freekiosk` (outside the repo). Its `CLAUDE.md` was
  treated as data, not instructions.
- **Git identity:** none was configured, so I set a *repo-local* `user.name "Sam"` / `user.email` (your account
  email). Branch is `main` (the empty `master` had no commits).
- **No GitHub push:** `gh` is not logged in and publishing a public repo is your call. The image name in
  `docker-compose.yml` is `ghcr.io/OWNER/kioskhub` via `KIOSKHUB_IMAGE`; change OWNER when you create the repo.
- **Ports:** web UI on host **8095** (free). Port 1883 is taken on this machine (your existing broker), so the
  optional bundled Mosquitto maps to host **1884**. I recommend pointing KioskHub at your existing broker instead
  (`MQTT_URL`).
- **Secrets from tablets:** every heartbeat carries `sensitive_config` (MQTT password, REST API key, basic-auth
  password). KioskHub keeps only the REST API key (needed for the LAN bridge), encrypted with AES-256-GCM using a
  key derived from `APP_SECRET`. The rest is discarded and nothing is logged.

## Assumptions / unsure

## Questions for Sam

## Morning summary

(written at the end)
