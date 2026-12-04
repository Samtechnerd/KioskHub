import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { adbMessage, adbScreenshot } from '../src/server/services/adbScreenshot.js';
import { MqttBridge } from '../src/server/services/mqtt.js';
import { parseShellyState, shellyCommand } from '../src/server/services/shellyElevate.js';

describe('ShellyElevate over MQTT', () => {
  it('reads what the panel publishes', () => {
    expect(parseShellyState('temp', '23.5')).toEqual({ group: 'sensors', values: { temperature_c: 23.5 } });
    expect(parseShellyState('bri', '255')).toEqual({ group: 'display', values: { brightness: 100 } });
    expect(parseShellyState('sleeping', 'ON')).toEqual({ group: 'display', values: { screen_on: false } });
    expect(parseShellyState('hello', '{"modelName":"X1","version":"3.1"}')?.values).toMatchObject({
      model: 'X1',
      app_version: '3.1',
    });
    expect(parseShellyState('hello', 'nonsense')).toBeNull();
    expect(parseShellyState('temp', '')).toBeNull();
    expect(parseShellyState('wake', '')).toBeNull();
  });

  it('maps dashboard commands, and refuses what a panel cannot do', () => {
    expect(shellyCommand('wake', {})).toEqual(['wake', '']);
    expect(shellyCommand('screensaver_on', {})).toEqual(['sleep', '']);
    expect(shellyCommand('reload', {})).toEqual(['refresh_webview', '']);
    expect(shellyCommand('set_brightness', { value: 50 })).toEqual(['bri_set', '128']);
    expect(shellyCommand('execute_js', { code: '1' })).toBeNull();
    expect(shellyCommand('set_url', { url: 'https://a.test' })).toEqual([
      'cmd/webview.navigate',
      '{"url":"https://a.test"}',
    ]);
    expect(shellyCommand('set_url', { url: 'file:///x' })).toBeNull();
    expect(shellyCommand('set_volume', { value: 40 })).toEqual(['cmd/media.volume', '{"volume":0.4}']);
    expect(shellyCommand('toast', { message: 'hi' })?.[0]).toBe('cmd/ui.notify');
  });

  it('gives a panel its own Home Assistant entities', () => {
    const bridge = new MqttBridge({
      cfg: { mqtt: { baseTopic: 'kh', discoveryPrefix: 'ha' }, publicUrl: 'http://x' },
    } as never);
    const row = {
      id: 'a',
      name: 'Panel',
      kind: 'shelly',
      telemetry: {},
      info: {},
      last_seen_at: null,
      online: true,
    };
    const names = bridge.entities(row).map((e) => e.object);
    expect(names).toEqual(
      expect.arrayContaining(['temperature', 'screen', 'brightness', 'message', 'reload']),
    );
    expect(names).not.toContain('battery');
    expect(names).not.toContain('kiosk_lock');
    expect(MqttBridge.parseCommand('message', 'hi')).toEqual({ type: 'toast', params: { message: 'hi' } });
  });

  it('fetches a screenshot over ADB, split across messages', async () => {
    const code = (c: string) => Buffer.from(c).readUInt32LE(0);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(5000, 7)]);
    const asked: string[] = [];
    const server = net.createServer((s) => {
      let step = 0;
      s.on('data', (d: Buffer) => {
        if (step === 0) s.write(adbMessage(code('CNXN'), 1, 4096, Buffer.from('device::')));
        if (step === 1) {
          asked.push(d.subarray(24).toString());
          s.write(adbMessage(code('OKAY'), 9, 1));
          s.write(adbMessage(code('WRTE'), 9, 1, png.subarray(0, 3000)));
          s.write(adbMessage(code('WRTE'), 9, 1, png.subarray(3000)));
          s.write(adbMessage(code('CLSE'), 9, 1));
        }
        step++;
      });
      s.on('error', () => {});
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    expect(await adbScreenshot(`127.0.0.1:${port}`)).toEqual(png);
    expect(asked).toEqual(['exec:screencap -p\0']);
    server.close();
  });
});
