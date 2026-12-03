-- ShellyElevate wall panels are devices too, but they talk MQTT instead of the kiosk app's cloud protocol.
ALTER TABLE devices ADD COLUMN kind text NOT NULL DEFAULT 'freekiosk' CHECK (kind IN ('freekiosk', 'shelly'));
ALTER TABLE devices ADD COLUMN external_id text UNIQUE; -- ShellyElevate's MQTT client id
