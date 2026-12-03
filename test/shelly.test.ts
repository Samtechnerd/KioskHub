import { describe, expect, it } from 'vitest';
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
    expect(shellyCommand('set_url', { url: 'https://a.test' })).toBeNull();
  });
});
