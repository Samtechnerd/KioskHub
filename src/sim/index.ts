import os from 'node:os';
import { SimDevice } from './device.js';

/**
 * Fake tablet fleet. Environment:
 *   SIM_SERVER_URL         KioskHub address (default http://localhost:8095)
 *   SIM_ENROLL_TOKEN       a reusable enrollment token (BOOTSTRAP_ENROLL_TOKEN on the server)
 *   SIM_DEVICES            number of devices (default 4)
 *   SIM_HEARTBEAT_SECONDS  heartbeat period (default 15; the real app uses 30)
 *   SIM_STATE_DIR          where device credentials are kept (default ./data/sim)
 *   SIM_LAN_BASE_PORT      first port of the fake local REST APIs (default 18080)
 */
const env = (k: string, d: string) => process.env[k] || d;

const serverUrl = env('SIM_SERVER_URL', 'http://localhost:8095');
const enrollToken = process.env.SIM_ENROLL_TOKEN;
if (!enrollToken) {
  console.error('SIM_ENROLL_TOKEN is required (set BOOTSTRAP_ENROLL_TOKEN on the server to the same value)');
  process.exit(1);
}
const count = Math.max(1, Math.min(50, Number(env('SIM_DEVICES', '4'))));
const heartbeatMs = Math.max(2, Number(env('SIM_HEARTBEAT_SECONDS', '15'))) * 1000;
const stateDir = env('SIM_STATE_DIR', './data/sim');
const basePort = Number(env('SIM_LAN_BASE_PORT', '18080'));

function lanAddress(): string {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}

const lanHost = env('SIM_LAN_HOST', lanAddress());
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
log(
  `simulator: ${count} device(s) -> ${serverUrl}, heartbeat ${heartbeatMs / 1000}s, LAN API on ${lanHost}:${basePort}+`,
);

const devices = Array.from(
  { length: count },
  (_, i) =>
    new SimDevice({
      index: i,
      serverUrl,
      enrollToken,
      stateDir,
      heartbeatMs,
      appVersion: '2.1.0-beta.4',
      lanPort: basePort + i,
      lanHost,
      log,
    }),
);
for (const d of devices) await d.start();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    devices.forEach((d) => d.stop());
    process.exit(0);
  });
}
