-- KioskHub initial schema

CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE users (
  id serial PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

CREATE TABLE sessions (
  id text PRIMARY KEY, -- sha256 of the cookie token
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  user_agent text
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE api_tokens (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  prefix text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE TABLE profiles (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  config jsonb NOT NULL DEFAULT '{}'::jsonb,   -- partial app config overlay
  pin_enc text,                                -- optional PIN to push, encrypted
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE groups (
  id serial PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  profile_id int REFERENCES profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  api_key_hash text NOT NULL UNIQUE,
  group_id int REFERENCES groups(id) ON DELETE SET NULL,
  profile_id int REFERENCES profiles(id) ON DELETE SET NULL,
  info jsonb NOT NULL DEFAULT '{}'::jsonb,         -- device_info sent at enrollment
  telemetry jsonb NOT NULL DEFAULT '{}'::jsonb,    -- latest heartbeat telemetry
  reported_config jsonb,                           -- latest config the app reported
  reported_config_version int NOT NULL DEFAULT 0,
  config_updated_at timestamptz,
  overrides jsonb NOT NULL DEFAULT '{}'::jsonb,    -- per-device config overlay (URL, brightness, ...)
  desired_version int NOT NULL DEFAULT 0,          -- version to push; > reported => apply
  desired_pin_enc text,
  rest_api_key_enc text,                           -- device local REST key (encrypted), for the LAN bridge
  lan_bridge boolean NOT NULL DEFAULT true,
  force_unenroll boolean NOT NULL DEFAULT false,
  android_id text,
  ip_address text,
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  notes text NOT NULL DEFAULT '',
  thumb_auto boolean NOT NULL DEFAULT false
);
CREATE INDEX devices_group ON devices(group_id);

CREATE TABLE enrollment_tokens (
  id serial PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  label text NOT NULL DEFAULT '',
  created_by int REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  max_uses int,            -- null = unlimited
  uses int NOT NULL DEFAULT 0,
  group_id int REFERENCES groups(id) ON DELETE SET NULL,
  profile_id int REFERENCES profiles(id) ON DELETE SET NULL,
  revoked boolean NOT NULL DEFAULT false,
  system boolean NOT NULL DEFAULT false   -- bootstrap token from the environment
);

CREATE TABLE apks (
  id serial PRIMARY KEY,
  filename text NOT NULL,
  package_name text NOT NULL DEFAULT '',
  version_name text NOT NULL DEFAULT '',
  version_code int,
  size bigint NOT NULL,
  sha256 text NOT NULL,
  path text NOT NULL,
  uploaded_by int REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE commands (
  id uuid PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  type text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  channel text NOT NULL CHECK (channel IN ('command', 'update', 'config', 'lan')),
  status text NOT NULL CHECK (status IN ('pending', 'sent', 'success', 'error', 'expired', 'cancelled')),
  apk_id int REFERENCES apks(id) ON DELETE SET NULL,
  target_version int,          -- config channel: the desired_version that completes it
  batch_id uuid,
  source text NOT NULL DEFAULT 'user',  -- user | schedule | api | mqtt | system
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz NOT NULL,
  result jsonb,
  error_message text
);
CREATE INDEX commands_device_status ON commands(device_id, status);
CREATE INDEX commands_created ON commands(created_at DESC);

CREATE TABLE screenshots (
  id bigserial PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  path text NOT NULL,
  size int NOT NULL
);
CREATE INDEX screenshots_device ON screenshots(device_id, received_at DESC);

CREATE TABLE telemetry_samples (
  id bigserial PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ts timestamptz NOT NULL DEFAULT now(),
  battery int,
  charging boolean,
  wifi_dbm int,
  free_storage_mb int,
  free_memory_mb int,
  uptime_s bigint,
  screen_on boolean,
  brightness real
);
CREATE INDEX telemetry_device_ts ON telemetry_samples(device_id, ts DESC);

CREATE TABLE activity (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  device_id uuid REFERENCES devices(id) ON DELETE CASCADE,
  kind text NOT NULL,
  message text NOT NULL,
  actor text,
  data jsonb
);
CREATE INDEX activity_ts ON activity(ts DESC);
CREATE INDEX activity_device ON activity(device_id, ts DESC);

CREATE TABLE schedules (
  id serial PRIMARY KEY,
  name text NOT NULL,
  cron text NOT NULL,
  timezone text NOT NULL DEFAULT 'UTC',
  target_type text NOT NULL CHECK (target_type IN ('device', 'group', 'all')),
  target_id text,
  action text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  last_result text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alert_channels (
  id serial PRIMARY KEY,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('email', 'webhook', 'ntfy')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alert_rules (
  id serial PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('offline', 'low_battery', 'rebooted', 'command_failed', 'storage_low')),
  threshold int,                 -- minutes (offline), percent (battery), MB (storage)
  group_id int REFERENCES groups(id) ON DELETE CASCADE,  -- null = all devices
  channel_ids int[] NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alerts (
  id bigserial PRIMARY KEY,
  rule_id int REFERENCES alert_rules(id) ON DELETE CASCADE,
  device_id uuid REFERENCES devices(id) ON DELETE CASCADE,
  kind text NOT NULL,
  message text NOT NULL,
  state text NOT NULL CHECK (state IN ('firing', 'resolved')),
  started_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  notified boolean NOT NULL DEFAULT false
);
CREATE INDEX alerts_state ON alerts(state, rule_id, device_id);
