import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type DeviceDetail } from '../api';
import { PageHead } from '../App';
import { ago } from '../format';
import { useApi } from '../hooks';
import { ErrorBox, Loading, Modal, OnlineBadge, useUi } from './ui';

interface Found {
  mqtt_configured: boolean;
  connected: boolean;
  found: { external_id: string; model: string | null; version: string | null }[];
}

export function AddShellyDialog({ onClose }: { onClose: () => void }) {
  const list = useApi<Found>('/api/shelly', { pollMs: 3000 });
  const { toast } = useUi();
  const nav = useNavigate();
  const [name, setName] = useState('Shelly panel');
  const add = async (external_id: string) => {
    try {
      const r = await api.post<{ id: string }>('/api/shelly', { external_id, name });
      onClose();
      nav(`/devices/${r.id}`);
    } catch (e: any) {
      toast(e.message, true);
    }
  };
  const s = list.data;
  return (
    <Modal title="Add a ShellyElevate panel" onClose={onClose}>
      <p className="muted small">
        On the panel: ShellyElevate settings → Home Assistant → MQTT. Enter this server as the broker, with
        the port, username and password from KioskHub's .env file.
      </p>
      {list.error && <ErrorBox error={list.error} />}
      {!s && !list.error && <Loading />}
      {s && !s.mqtt_configured && <ErrorBox error="MQTT is not set up (MQTT_URL is empty)." />}
      {s?.mqtt_configured && !s.connected && <ErrorBox error="Not connected to the MQTT broker." />}
      {s && s.found.length === 0 && <div className="empty small">Waiting for a panel to connect…</div>}
      {s && s.found.length > 0 && (
        <>
          <label>
            Name
            <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </label>
          {s.found.map((p) => (
            <div className="row" key={p.external_id} style={{ gap: 8, marginTop: 8 }}>
              <span>
                <b>{p.external_id}</b> <span className="muted small">{p.model}</span>
              </span>
              <div className="spacer" />
              <button className="btn primary sm" disabled={!name.trim()} onClick={() => add(p.external_id)}>
                Add
              </button>
            </div>
          ))}
        </>
      )}
    </Modal>
  );
}

/** The whole device page of a ShellyElevate panel: what it reports, and the few things it can be told. */
export function ShellyPanel({ d, isAdmin }: { d: DeviceDetail; isAdmin: boolean }) {
  const { toast, confirm } = useUi();
  const t = d.telemetry;
  const [brightness, setBrightness] = useState<number | null>(null);
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState('');
  const [volume, setVolume] = useState(50);
  const [address, setAddress] = useState(d.lan_address ?? '');
  const shown = brightness ?? t.display?.brightness ?? 50;

  const send = async (type: string, label: string, params: Record<string, unknown> = {}) => {
    try {
      await api.post('/api/commands', { type, params, device_ids: [d.id] });
      toast(`${label} sent`);
    } catch (e: any) {
      toast(e.message, true);
    }
  };
  const rows: [string, string | undefined][] = [
    ['Screen', t.display?.screen_on === undefined ? undefined : t.display.screen_on ? 'Awake' : 'Asleep'],
    ['Brightness', t.display?.brightness === undefined ? undefined : `${t.display.brightness}%`],
    ['Temperature', t.sensors?.temperature_c === undefined ? undefined : `${t.sensors.temperature_c} °C`],
    ['Humidity', t.sensors?.humidity === undefined ? undefined : `${t.sensors.humidity}%`],
    ['Light', t.sensors?.lux === undefined ? undefined : `${t.sensors.lux} lx`],
    ['Relay', t.sensors?.relay === undefined ? undefined : t.sensors.relay ? 'On' : 'Off'],
    ['Model', t.system?.model],
    ['ShellyElevate', t.system?.app_version],
  ];

  return (
    <>
      <div className="small" style={{ marginBottom: 6 }}>
        <Link to="/">← Devices</Link>
      </div>
      <PageHead
        title={d.name}
        sub={
          <span className="row" style={{ gap: 8 }}>
            <OnlineBadge online={d.online} />
            <span>ShellyElevate panel · seen {ago(d.last_seen_at)}</span>
          </span>
        }
      />
      <div className="grid two" style={{ alignItems: 'start' }}>
        <div className="card card-body">
          <h2>Status</h2>
          <dl className="kv">
            {rows.map(([k, v]) => (
              <div key={k} style={{ display: 'contents' }}>
                <dt>{k}</dt>
                <dd>{v ?? '—'}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="card card-body stack">
          <h2>Screen</h2>
          {d.screenshot_id ? (
            <img
              src={`/api/screenshots/${d.screenshot_id}`}
              alt={`Screen of ${d.name}`}
              style={{ width: '100%', borderRadius: 8 }}
            />
          ) : (
            <div className="empty small">No picture yet.</div>
          )}
          {isAdmin && (
            <>
              <form
                className="row"
                style={{ gap: 8 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  void api.patch(`/api/devices/${d.id}`, { lan_address: address.trim() }).then(
                    () => toast('Address saved'),
                    (err: any) => toast(err.message, true),
                  );
                }}
              >
                <input
                  placeholder="Panel IP address"
                  aria-label="Panel IP address"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button className="btn">Save</button>
              </form>
              <button
                className="btn"
                disabled={!d.lan_address}
                onClick={() => send('screenshot', 'Screenshot request')}
              >
                Take screenshot
              </button>
              <p className="muted small">
                Pictures come over ADB, so ADB over Wi-Fi must stay on at the panel. While it is on, anyone on
                your network can control the panel.
              </p>
            </>
          )}
        </div>
        {isAdmin && (
          <div className="card card-body stack">
            <h2>Controls</h2>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button className="btn" onClick={() => send('wake', 'Wake')}>
                Wake
              </button>
              <button className="btn" onClick={() => send('screensaver_on', 'Sleep')}>
                Sleep
              </button>
              <button className="btn" onClick={() => send('reload', 'Reload')}>
                Reload page
              </button>
              <button
                className="btn"
                onClick={async () => {
                  if (await confirm('Reboot panel?', `${d.name} will be offline for a minute or two.`))
                    await send('reboot', 'Reboot');
                }}
              >
                Reboot
              </button>
            </div>
            <label>
              Brightness {shown}%
              <input
                type="range"
                min={0}
                max={100}
                value={shown}
                onChange={(e) => setBrightness(Number(e.target.value))}
              />
            </label>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn" onClick={() => send('set_brightness', 'Brightness', { value: shown })}>
                Set brightness
              </button>
              <div className="spacer" />
              <button
                className="btn ghost"
                onClick={async () => {
                  if (await confirm('Remove panel?', `${d.name} is removed from KioskHub only.`)) {
                    await api.del(`/api/devices/${d.id}`).catch((e) => toast(e.message, true));
                  }
                }}
              >
                Remove from KioskHub
              </button>
            </div>
            <form
              className="row"
              style={{ gap: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                void send('set_url', 'Page', { url });
              }}
            >
              <input
                type="url"
                required
                placeholder="https://page to show"
                aria-label="Page to show"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                style={{ flex: 1 }}
              />
              <button className="btn">Show page</button>
            </form>
            <form
              className="row"
              style={{ gap: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                void send('toast', 'Message', { message });
              }}
            >
              <input
                required
                maxLength={500}
                placeholder="Message to pop up"
                aria-label="Message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                style={{ flex: 1 }}
              />
              <button className="btn">Send message</button>
            </form>
            <label>
              Volume {volume}%
              <input
                type="range"
                min={0}
                max={100}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
              />
            </label>
            <div className="row">
              <button className="btn" onClick={() => send('set_volume', 'Volume', { value: volume })}>
                Set volume
              </button>
            </div>
            <p className="muted small">
              "Show page" is temporary: Reload page goes back to the panel's own dashboard.
            </p>
            <p className="muted small">
              Automatic brightness on the panel can override the value set here. The dashboard page and
              screensaver are changed in ShellyElevate.
            </p>
          </div>
        )}
      </div>
    </>
  );
}
