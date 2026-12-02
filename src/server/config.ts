import { BRAND } from '../shared/brand.js';

function env(name: string, def?: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
}
function int(name: string, def: number): number {
  const v = env(name);
  const n = v === undefined ? def : Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}
function bool(name: string, def: boolean): boolean {
  const v = env(name);
  if (v === undefined) return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export function loadConfig() {
  const publicUrl = (env('PUBLIC_URL', 'http://localhost:8095') as string).replace(/\/$/, '');
  return {
    port: int('PORT', 8080),
    host: env('HOST', '0.0.0.0') as string,
    publicUrl,
    databaseUrl: env('DATABASE_URL', 'postgres://kioskhub:kioskhub@localhost:5432/kioskhub') as string,
    dataDir: env('DATA_DIR', './data') as string,
    /** Used to encrypt secrets at rest. Required in production. */
    appSecret: env('APP_SECRET'),
    orgName: env('ORG_NAME', BRAND.name) as string,
    logLevel: env('LOG_LEVEL', 'info') as string,
    cookieSecure:
      env('COOKIE_SECURE') === undefined ? publicUrl.startsWith('https://') : bool('COOKIE_SECURE', false),
    sessionDays: int('SESSION_DAYS', 14),
    offlineAfterSeconds: int('OFFLINE_AFTER_SECONDS', 90),
    commandTtlMinutes: int('COMMAND_TTL_MINUTES', 60),
    enrollTokenHours: int('ENROLL_TOKEN_HOURS', 24),
    bootstrapEnrollToken: env('BOOTSTRAP_ENROLL_TOKEN'),
    adminEmail: env('ADMIN_EMAIL'),
    adminPassword: env('ADMIN_PASSWORD'),
    telemetryIntervalSeconds: int('TELEMETRY_SAMPLE_SECONDS', 60),
    retentionDays: int('RETENTION_DAYS', 30),
    screenshotsKeep: int('SCREENSHOTS_KEEP', 20),
    thumbnailMinutes: int('THUMBNAIL_MINUTES', 10),
    /** Periodic thumbnails for every device (otherwise per device, in its settings). */
    autoThumbnails: bool('AUTO_THUMBNAILS', false),
    maxApkMb: int('MAX_APK_MB', 300),
    smtp: {
      host: env('SMTP_HOST'),
      port: int('SMTP_PORT', 587),
      secure: bool('SMTP_SECURE', false),
      user: env('SMTP_USER'),
      pass: env('SMTP_PASSWORD'),
      from: env('SMTP_FROM', `${BRAND.name} <kioskhub@localhost>`) as string,
    },
    mqtt: {
      url: env('MQTT_URL'),
      username: env('MQTT_USERNAME'),
      password: env('MQTT_PASSWORD'),
      baseTopic: env('MQTT_BASE_TOPIC', BRAND.slug) as string,
      discoveryPrefix: env('MQTT_DISCOVERY_PREFIX', 'homeassistant') as string,
    },
    lanBridgeTimeoutMs: int('LAN_BRIDGE_TIMEOUT_MS', 4000),
    /** Background loops (alerts, scheduler, expiry). Tests turn them off. */
    backgroundJobs: bool('BACKGROUND_JOBS', true),
  };
}

export type AppConfig = ReturnType<typeof loadConfig>;
