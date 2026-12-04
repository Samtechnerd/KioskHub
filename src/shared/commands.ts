/**
 * Every action KioskHub can send to a device, shared by the server and the dashboard.
 *
 * Channels:
 *  - command: queued, picked up by the app from GET /api/v1/devices/{id}/commands/
 *  - update:  APK install, picked up from GET /api/v1/devices/{id}/updates/
 *  - config:  a settings change, delivered with the next heartbeat (sync_action "apply")
 *  - lan:     run by the server against the tablet's local REST API (LAN bridge)
 */
export type Channel = 'command' | 'update' | 'config' | 'lan';

export interface ParamDef {
  name: string;
  label: string;
  kind: 'text' | 'number' | 'url' | 'password' | 'textarea' | 'apk';
  min?: number;
  max?: number;
  required?: boolean;
  placeholder?: string;
}

export interface CommandDef {
  type: string;
  label: string;
  channel: Channel;
  category: 'Screen' | 'Content' | 'Audio' | 'System' | 'Security';
  params?: ParamDef[];
  /** Ask for confirmation in the UI. */
  confirm?: boolean;
  /** Params that must never be stored once the device has them. */
  secretParams?: string[];
}

export const COMMANDS: CommandDef[] = [
  { type: 'reload', label: 'Reload page', channel: 'command', category: 'Content' },
  {
    type: 'set_url',
    label: 'Change URL',
    channel: 'config',
    category: 'Content',
    params: [{ name: 'url', label: 'URL', kind: 'url', required: true, placeholder: 'https://example.com' }],
  },
  { type: 'clear_cache', label: 'Clear web cache', channel: 'command', category: 'Content' },
  {
    type: 'execute_js',
    label: 'Run JavaScript',
    channel: 'command',
    category: 'Content',
    params: [{ name: 'code', label: 'Code', kind: 'textarea', required: true }],
    confirm: true,
  },
  {
    type: 'launch_app',
    label: 'Launch app',
    channel: 'command',
    category: 'Content',
    params: [
      {
        name: 'package_name',
        label: 'Package',
        kind: 'text',
        required: true,
        placeholder: 'com.example.app',
      },
    ],
  },
  { type: 'screen_on', label: 'Screen on', channel: 'command', category: 'Screen' },
  { type: 'screen_off', label: 'Screen off', channel: 'command', category: 'Screen' },
  { type: 'wake', label: 'Wake', channel: 'command', category: 'Screen' },
  { type: 'screensaver_on', label: 'Screensaver on', channel: 'command', category: 'Screen' },
  { type: 'screensaver_off', label: 'Screensaver off', channel: 'command', category: 'Screen' },
  {
    type: 'set_brightness',
    label: 'Set brightness',
    channel: 'config',
    category: 'Screen',
    params: [{ name: 'value', label: 'Brightness %', kind: 'number', min: 0, max: 100, required: true }],
  },
  { type: 'screenshot', label: 'Take screenshot', channel: 'command', category: 'Screen' },
  {
    type: 'set_volume',
    label: 'Set volume',
    channel: 'lan',
    category: 'Audio',
    params: [{ name: 'value', label: 'Volume %', kind: 'number', min: 0, max: 100, required: true }],
  },
  {
    type: 'speak',
    label: 'Speak text',
    channel: 'command',
    category: 'Audio',
    params: [{ name: 'text', label: 'Text', kind: 'text', required: true }],
  },
  {
    type: 'play_sound',
    label: 'Play sound',
    channel: 'command',
    category: 'Audio',
    params: [{ name: 'url', label: 'Sound URL', kind: 'url', required: true }],
  },
  { type: 'audio_stop', label: 'Stop audio', channel: 'command', category: 'Audio' },
  {
    type: 'toast',
    label: 'Show message',
    channel: 'command',
    category: 'System',
    params: [{ name: 'message', label: 'Message', kind: 'text', required: true }],
  },
  // FreeKiosk 2.1.0+: shows the PIN screen on the tablet.
  { type: 'open_settings', label: 'Open settings', channel: 'lan', category: 'System' },
  { type: 'reboot', label: 'Reboot', channel: 'command', category: 'System', confirm: true },
  {
    type: 'add_wifi_network',
    label: 'Add Wi-Fi network',
    channel: 'command',
    category: 'System',
    params: [
      { name: 'ssid', label: 'SSID', kind: 'text', required: true },
      { name: 'password', label: 'Password', kind: 'password' },
    ],
    secretParams: ['password'],
  },
  {
    type: 'install_apk',
    label: 'Install APK',
    channel: 'update',
    category: 'System',
    params: [{ name: 'apk_id', label: 'APK', kind: 'apk', required: true }],
    confirm: true,
  },
  { type: 'push_config', label: 'Re-push configuration', channel: 'config', category: 'System' },
  { type: 'kiosk_lock', label: 'Lock (kiosk mode on)', channel: 'config', category: 'Security' },
  {
    type: 'kiosk_unlock',
    label: 'Unlock (kiosk mode off)',
    channel: 'config',
    category: 'Security',
    confirm: true,
  },
  {
    type: 'set_pin',
    label: 'Set PIN',
    channel: 'config',
    category: 'Security',
    params: [{ name: 'pin', label: 'New PIN (4-6 digits)', kind: 'password', required: true }],
    secretParams: ['pin'],
    confirm: true,
  },
];

export const COMMAND_BY_TYPE: Record<string, CommandDef> = Object.fromEntries(
  COMMANDS.map((c) => [c.type, c]),
);
