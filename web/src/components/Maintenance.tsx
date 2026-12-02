import { useState } from 'react';
import { api, type Device } from '../api';
import { ago } from '../format';
import { Icon, Modal, useUi } from './ui';

const PRESETS = ['Under maintenance', 'Out of order', 'This kiosk is not in use', 'Back soon'];
const MAX = 200;

/** Shown wherever a device is listed while it is in maintenance mode. */
export function MaintenanceBadge({ d }: { d: Pick<Device, 'maintenance'> }) {
  if (!d.maintenance) return null;
  return (
    <span className="badge warning" title={`Maintenance: ${d.maintenance.message}`}>
      <Icon name="wrench" size={12} /> Maintenance
    </span>
  );
}

/**
 * Switch maintenance mode on (with a message) or off, for one device or a selection.
 * `current` is the message of a single device that is already in maintenance, if any.
 */
export function MaintenanceDialog({
  deviceIds,
  label,
  current,
  onClose,
  onDone,
}: {
  deviceIds: string[];
  label: string;
  current?: Device['maintenance'];
  onClose: () => void;
  onDone?: () => void;
}) {
  const { toast } = useUi();
  const [message, setMessage] = useState(current?.message ?? PRESETS[0]);
  const [busy, setBusy] = useState(false);

  async function send(on: boolean) {
    setBusy(true);
    try {
      await api.post('/api/maintenance', {
        on,
        message: on ? message.trim() : undefined,
        device_ids: deviceIds,
      });
      toast(
        on
          ? `Maintenance mode on for ${label}: the screen changes within about 30 seconds`
          : `Maintenance mode off for ${label}: the page comes back within about 30 seconds`,
      );
      onDone?.();
      onClose();
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Maintenance mode · ${label}`}
      onClose={onClose}
      footer={
        <>
          {(current || deviceIds.length > 1) && (
            <button className="btn" disabled={busy} onClick={() => void send(false)}>
              Turn off
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !message.trim()} onClick={() => void send(true)}>
            {current ? 'Update message' : 'Turn on'}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted small" style={{ margin: 0 }}>
          The kiosk shows this message full screen instead of its page, and stays on it (even after a restart)
          until you turn maintenance mode off. Its page then comes back as it was.
          {current && (
            <>
              {' '}
              On since {ago(current.since)}
              {current.by ? ` (by ${current.by})` : ''}.
            </>
          )}
        </p>
        <label className="field">
          <span>Message on the screen</span>
          <input
            value={message}
            maxLength={MAX}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && message.trim() && void send(true)}
            autoFocus
          />
        </label>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {PRESETS.map((p) => (
            <button
              key={p}
              className={`btn sm ${p === message ? 'primary' : ''}`}
              onClick={() => setMessage(p)}
            >
              {p}
            </button>
          ))}
        </div>
        <div className="maint-preview" aria-label="Preview">
          <Icon name="wrench" size={28} />
          <b>{message.trim() || 'Under maintenance'}</b>
        </div>
      </div>
    </Modal>
  );
}
