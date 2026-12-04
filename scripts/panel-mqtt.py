#!/usr/bin/env python3
"""Copy KioskHub's MQTT login from .env onto a ShellyElevate panel over ADB, so nothing is typed on the panel.

Usage: scripts/panel-mqtt.py <panel-ip>

Needs ADB over Wi-Fi switched on and a panel build with `su`. Set ADB=/path/to/adb if adb is not on PATH.
The password is read from .env and sent on standard input: it is never printed or put on a command line.
"""
import os
import shutil
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlsplit

APP = 'me.rapierxbox.shellyelevatev2'
PREFS = f'/data/data/{APP}/shared_prefs/ShellyElevateV2.xml'
ROOT = Path(__file__).resolve().parent.parent


def read_env(path):
    env = {}
    for line in path.read_text().splitlines():
        key, sep, value = line.partition('=')
        if sep and not key.lstrip().startswith('#'):
            if len(value) >= 2 and value[0] == value[-1] and value[0] in '\'"':
                value = value[1:-1]
            env[key.strip()] = value
    return env


def with_mqtt(xml_text, broker, port, user, password):
    root = ET.fromstring(xml_text)
    wanted = {
        'mqttEnabled': ('boolean', 'true'),
        'mqttBroker': ('string', broker),
        'mqttPort': ('int', str(port)),
        'mqttUsername': ('string', user),
        'mqttPassword': ('string', password),
        # Off, or Home Assistant would get a second set of entities next to the ShellyElevate integration's.
        'mqttHomeAssistantDiscovery': ('boolean', 'false'),
    }
    for node in list(root):
        if node.get('name') in wanted:
            root.remove(node)
    for name, (tag, value) in wanted.items():
        node = ET.SubElement(root, tag, name=name)
        if tag == 'string':
            node.text = value
        else:
            node.set('value', value)
    return "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n" + ET.tostring(root, encoding='unicode') + '\n'


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    env = read_env(ROOT / '.env')
    url = urlsplit(env.get('MQTT_URL', ''))
    user, password = env.get('MQTT_USERNAME'), env.get('MQTT_PASSWORD')
    if not (url.hostname and user and password):
        sys.exit('Set MQTT_URL, MQTT_USERNAME and MQTT_PASSWORD in .env first (scripts/set-mqtt.sh).')
    if url.hostname in ('mosquitto', 'localhost', '127.0.0.1'):
        sys.exit('MQTT_URL names a host the panel cannot reach. Use the broker\'s network address.')

    adb = os.environ.get('ADB') or shutil.which('adb') or '/media/sam/3TB-A/android-emulator/sdk/platform-tools/adb'
    serial = f'{sys.argv[1]}:5555'

    def run(*args, stdin=None):
        done = subprocess.run([adb, *args], input=stdin, capture_output=True, text=True, timeout=60)
        if done.returncode:
            sys.exit(f'adb failed: {done.stderr.strip() or done.stdout.strip()}')
        return done.stdout

    def shell(command, stdin=None):
        return run('-s', serial, 'shell', command, stdin=stdin)

    run('connect', serial)
    old = shell(f'su 0 cat {PREFS}').replace('\r', '')
    new = with_mqtt(old, f'tcp://{url.hostname}', url.port or 1883, user, password)

    # The app holds its settings in memory, so it has to be stopped while the file changes.
    shell(f'su 0 am force-stop {APP}')
    try:
        shell(f'su 0 cp -p {PREFS} {PREFS}.before-mqtt')
        shell(f"su 0 sh -c 'cat > {PREFS}'", stdin=new)
        written = shell(f'su 0 cat {PREFS}').replace('\r', '')
        if written.strip() != new.strip():
            shell(f'su 0 cp -p {PREFS}.before-mqtt {PREFS}')
            sys.exit('The settings did not save correctly; the old ones were put back.')
    finally:
        time.sleep(1)
        shell(f'su 0 am start -n {APP}/.MainActivity')
    print(f'Done. The panel was restarted and should now connect to tcp://{url.hostname}:{url.port or 1883}.')


if __name__ == '__main__':
    main()
