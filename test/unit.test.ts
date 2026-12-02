import { describe, expect, it } from 'vitest';
import { deepMerge, getPath, setPath } from '../src/server/configMerge.js';
import { SecretBox, enrollCode, hashPassword, verifyPassword } from '../src/server/crypto.js';
import { checkCondition } from '../src/server/services/alerts.js';
import { MqttBridge } from '../src/server/services/mqtt.js';
import { validateParams } from '../src/server/services/commands.js';
import { lanHostPort } from '../src/server/services/lanBridge.js';
import { COMMAND_BY_TYPE } from '../src/shared/commands.js';
import { parseManifest } from '../src/server/apk.js';

describe('config merge', () => {
  it('merges nested objects and replaces arrays and scalars', () => {
    const out = deepMerge(
      { general: { url: 'a', urlRotation: { list: [1, 2], enabled: false } }, display: { b: 1 } },
      { general: { url: 'b', urlRotation: { list: [3] } } },
    );
    expect(out).toEqual({
      general: { url: 'b', urlRotation: { list: [3], enabled: false } },
      display: { b: 1 },
    });
  });
  it('does not mutate its inputs', () => {
    const a = { x: { y: 1 } };
    deepMerge(a, { x: { y: 2 } });
    expect(a.x.y).toBe(1);
  });
  it('sets and gets dotted paths', () => {
    const o = setPath({}, 'security.kioskEnabled', true);
    expect(o).toEqual({ security: { kioskEnabled: true } });
    expect(getPath(o, 'security.kioskEnabled')).toBe(true);
    expect(getPath(o, 'nope.deeper')).toBeUndefined();
  });
});

describe('crypto', () => {
  it('hashes and verifies passwords', async () => {
    const h = await hashPassword('correct horse');
    expect(h).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });
  it('round-trips secrets and rejects tampering', () => {
    const box = new SecretBox('k1');
    const enc = box.encrypt('s3cret');
    expect(enc).not.toContain('s3cret');
    expect(box.decrypt(enc)).toBe('s3cret');
    expect(new SecretBox('k2').decrypt(enc)).toBeNull();
    expect(box.decrypt(enc.slice(0, -4) + 'AAAA')).toBeNull();
    expect(box.decrypt(null)).toBeNull();
  });
  it('makes readable enrollment codes', () => {
    expect(enrollCode()).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });
});

describe('command validation', () => {
  it('requires params and checks ranges', () => {
    expect(() => validateParams(COMMAND_BY_TYPE.set_url, {})).toThrow(/Missing/);
    expect(() => validateParams(COMMAND_BY_TYPE.set_url, { url: 'javascript:alert(1)' })).toThrow(/http/);
    expect(validateParams(COMMAND_BY_TYPE.set_url, { url: 'https://x.test' })).toEqual({
      url: 'https://x.test',
    });
    expect(() => validateParams(COMMAND_BY_TYPE.set_brightness, { value: 150 })).toThrow(/<= 100/);
    expect(validateParams(COMMAND_BY_TYPE.set_brightness, { value: '40' })).toEqual({ value: 40 });
    expect(() => validateParams(COMMAND_BY_TYPE.set_pin, { pin: '12' })).toThrow(/PIN/);
  });
});

describe('alert conditions', () => {
  const base = { id: 'd', name: 'Tab', group_id: null, enrolled_at: new Date(0) };
  it('offline after the threshold', () => {
    const now = Date.now();
    const recent = checkCondition(
      { kind: 'offline', threshold: 5 },
      { ...base, last_seen_at: new Date(now - 60_000), telemetry: {} },
      now,
    );
    expect(recent.firing).toBe(false);
    const old = checkCondition(
      { kind: 'offline', threshold: 5 },
      { ...base, last_seen_at: new Date(now - 6 * 60_000), telemetry: {} },
      now,
    );
    expect(old.firing).toBe(true);
  });
  it('low battery ignores charging devices and has hysteresis', () => {
    const t = (level: number, charging: boolean) => ({
      ...base,
      last_seen_at: new Date(),
      telemetry: { battery: { level, charging } },
    });
    expect(checkCondition({ kind: 'low_battery', threshold: 20 }, t(10, false)).firing).toBe(true);
    expect(checkCondition({ kind: 'low_battery', threshold: 20 }, t(10, true)).firing).toBe(false);
    const hovering = checkCondition({ kind: 'low_battery', threshold: 20 }, t(22, false));
    expect(hovering.firing).toBe(false);
    expect(hovering.clear).toBe(false);
    expect(checkCondition({ kind: 'low_battery', threshold: 20 }, t(30, false)).clear).toBe(true);
  });
  it('no battery, no battery alert', () => {
    expect(
      checkCondition(
        { kind: 'low_battery', threshold: 20 },
        { ...base, last_seen_at: new Date(), telemetry: {} },
      ).firing,
    ).toBe(false);
  });
});

describe('MQTT command mapping', () => {
  it('maps Home Assistant payloads to commands', () => {
    expect(MqttBridge.parseCommand('screen', 'ON')).toEqual({ type: 'screen_on', params: {} });
    expect(MqttBridge.parseCommand('screen', 'OFF')).toEqual({ type: 'screen_off', params: {} });
    expect(MqttBridge.parseCommand('brightness', '42')).toEqual({
      type: 'set_brightness',
      params: { value: 42 },
    });
    expect(MqttBridge.parseCommand('url', 'https://a.test')).toEqual({
      type: 'set_url',
      params: { url: 'https://a.test' },
    });
    expect(MqttBridge.parseCommand('reload', 'PRESS')).toEqual({ type: 'reload', params: {} });
    expect(MqttBridge.parseCommand('format_disk', 'PRESS')).toBeNull();
  });
  it('normalises brightness to percent', () => {
    const s = MqttBridge.statePayload({
      id: 'x',
      name: 'n',
      info: {},
      last_seen_at: null,
      online: true,
      telemetry: { display: { brightness: 0.42, screen_on: true }, battery: { level: 50, charging: false } },
    });
    expect(s.brightness).toBe(42);
    expect(s.battery).toBe(50);
    expect(s.online).toBe(true);
  });
});

/** Build a minimal binary AndroidManifest.xml (AXML) with a <manifest> element. */
export function buildAxml(pkg: string, versionName: string, versionCode: number): Buffer {
  const strings = ['manifest', 'package', 'versionName', 'versionCode'];
  const enc = strings.map((s) => {
    const b = Buffer.from(s, 'utf8');
    return Buffer.concat([Buffer.from([s.length, b.length]), b, Buffer.from([0])]);
  });
  const values = [pkg, versionName].map((s) => {
    const b = Buffer.from(s, 'utf8');
    return Buffer.concat([Buffer.from([s.length, b.length]), b, Buffer.from([0])]);
  });
  const all = [...enc, ...values];
  const offsets: number[] = [];
  let o = 0;
  for (const e of all) {
    offsets.push(o);
    o += e.length;
  }
  let data = Buffer.concat(all);
  while (data.length % 4) data = Buffer.concat([data, Buffer.from([0])]);
  const poolHeader = Buffer.alloc(28);
  const offs = Buffer.alloc(all.length * 4);
  offsets.forEach((v, i) => offs.writeUInt32LE(v, i * 4));
  poolHeader.writeUInt16LE(0x0001, 0);
  poolHeader.writeUInt16LE(28, 2);
  poolHeader.writeUInt32LE(28 + offs.length + data.length, 4);
  poolHeader.writeUInt32LE(all.length, 8);
  poolHeader.writeUInt32LE(0, 12);
  poolHeader.writeUInt32LE(0x100, 16); // UTF-8
  poolHeader.writeUInt32LE(28 + offs.length, 20);
  const pool = Buffer.concat([poolHeader, offs, data]);

  const attr = (nameIdx: number, raw: number, type: number, value: number) => {
    const a = Buffer.alloc(20);
    a.writeUInt32LE(0xffffffff, 0);
    a.writeUInt32LE(nameIdx, 4);
    a.writeInt32LE(raw, 8);
    a.writeUInt16LE(8, 12);
    a.writeUInt8(type, 15);
    a.writeUInt32LE(value, 16);
    return a;
  };
  const attrs = Buffer.concat([attr(1, 4, 0x03, 4), attr(2, 5, 0x03, 5), attr(3, -1, 0x10, versionCode)]);
  const el = Buffer.alloc(36);
  el.writeUInt16LE(0x0102, 0);
  el.writeUInt16LE(16, 2);
  el.writeUInt32LE(36 + attrs.length, 4);
  el.writeUInt32LE(1, 8);
  el.writeUInt32LE(0xffffffff, 12);
  el.writeUInt32LE(0xffffffff, 16);
  el.writeUInt32LE(0, 20); // name = "manifest"
  el.writeUInt16LE(20, 24);
  el.writeUInt16LE(20, 26);
  el.writeUInt16LE(3, 28);
  const body = Buffer.concat([pool, el, attrs]);
  const head = Buffer.alloc(8);
  head.writeUInt16LE(0x0003, 0);
  head.writeUInt16LE(8, 2);
  head.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([head, body]);
}

describe('APK manifest parser', () => {
  it('reads package, versionName and versionCode', () => {
    expect(parseManifest(buildAxml('com.example.kiosk', '1.2.3', 42))).toEqual({
      packageName: 'com.example.kiosk',
      versionName: '1.2.3',
      versionCode: 42,
    });
  });
  it('rejects non-AXML data', () => {
    expect(parseManifest(Buffer.from('not a manifest at all'))).toBeNull();
  });
});

describe('lanHostPort', () => {
  it('adds the REST port only when the address has none', () => {
    expect(lanHostPort('192.168.1.5', 8080)).toBe('192.168.1.5:8080');
    expect(lanHostPort('172.22.0.1:18081', 8080)).toBe('172.22.0.1:18081');
    expect(lanHostPort('tab.lan', 9000)).toBe('tab.lan:9000');
    expect(lanHostPort('[fd00::5]:8080', 1)).toBe('[fd00::5]:8080');
  });
});
