-- Default alert rules for a fresh install. They show in the dashboard only;
-- attach a channel (email, webhook, ntfy) to be notified. Delete or edit freely.
INSERT INTO alert_rules(name, kind, threshold, channel_ids, enabled)
SELECT * FROM (VALUES
  ('Device offline', 'offline', 5, '{}'::int[], true),
  ('Low battery', 'low_battery', 20, '{}'::int[], true),
  ('Command failed', 'command_failed', NULL::int, '{}'::int[], true)
) AS v(name, kind, threshold, channel_ids, enabled)
WHERE NOT EXISTS (SELECT 1 FROM alert_rules);
