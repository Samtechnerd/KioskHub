-- Maintenance mode: while `maintenance` is set the kiosk shows a full-screen message instead of its page.
-- `maintenance_restore` holds the page settings the device had before, pushed back when maintenance ends.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS maintenance jsonb;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS maintenance_restore jsonb;
