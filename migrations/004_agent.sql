-- KioskHub Agent (optional companion app): pairing code (encrypted) and an optional address override.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS agent_key_enc text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS agent_address text;
