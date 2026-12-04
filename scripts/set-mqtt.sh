#!/usr/bin/env bash
# Point KioskHub at an MQTT broker (e.g. Home Assistant's), asking for the login so it never has to be shared.
# Usage: scripts/set-mqtt.sh [mqtt://host:1883]
set -euo pipefail
cd "$(dirname "$0")/.."
env_file=${ENV_FILE:-.env}
url=${1:-mqtt://192.168.2.112:1883}

[ -f "$env_file" ] || { echo "No $env_file here." >&2; exit 1; }
echo "Broker: $url"
read -r -p "MQTT username: " user
read -r -s -p "MQTT password (hidden as you type): " pass
echo
[ -n "$user" ] && [ -n "$pass" ] || { echo "Both are needed. Nothing changed." >&2; exit 1; }
case "$url$user$pass" in *"'"*) echo "Single quotes (') are not supported. Nothing changed." >&2; exit 1 ;; esac

umask 077
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
grep -vE '^MQTT_(URL|USERNAME|PASSWORD)=' "$env_file" > "$tmp" || true
printf "MQTT_URL='%s'\nMQTT_USERNAME='%s'\nMQTT_PASSWORD='%s'\n" "$url" "$user" "$pass" >> "$tmp"
cat "$tmp" > "$env_file"
echo "Saved."

[ -n "${NO_RESTART:-}" ] && exit 0
docker compose -p kioskhub up -d app
sleep 8
docker compose -p kioskhub logs app --since 15s 2>&1 | grep -i mqtt | tail -3 || true
