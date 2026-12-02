-- Optional address the server uses for a device's local REST API instead of the IP the device
-- reports (for NAT, emulators or port forwards). "host" or "host:port".
ALTER TABLE devices ADD COLUMN IF NOT EXISTS lan_address text;
