import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type Device, type Group, type Profile } from '../api';
import { PageHead, useAuth } from '../App';
import { ago, mb, shortUrl } from '../format';
import { useApi, useTick } from '../hooks';
import {
  Battery,
  Empty,
  ErrorBox,
  Icon,
  Loading,
  Modal,
  OnlineBadge,
  SignalBars,
  useUi,
} from '../components/ui';
import { CommandPanel } from '../components/CommandPanel';
import { MaintenanceBadge, MaintenanceDialog } from '../components/Maintenance';
import { AddShellyDialog } from '../components/Shelly';

const live = (e: { type: string }) =>
  ['device', 'device_removed', 'screenshot', 'command', 'alert'].includes(e.type);

export function DevicesPage() {
  useTick(15000);
  const { isAdmin } = useAuth();
  const { toast } = useUi();
  const devices = useApi<Device[]>('/api/devices', { live, pollMs: 30000 });
  const groups = useApi<Group[]>('/api/groups', { live: (e) => e.type === 'device' });
  const [q, setQ] = useState('');
  const [group, setGroup] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  const [view, setView] = useState<'grid' | 'table'>(
    () => (localStorage.getItem('kh.view') as any) || 'grid',
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [enroll, setEnroll] = useState(false);
  const [shelly, setShelly] = useState(false);
  const [bulkCmd, setBulkCmd] = useState(false);
  const [bulkMaint, setBulkMaint] = useState(false);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (devices.data ?? []).filter((d) => {
      if (group === 'none' ? d.group_id !== null : group && String(d.group_id) !== group) return false;
      if (status === 'online' && !d.online) return false;
      if (status === 'offline' && d.online) return false;
      if (status === 'alerts' && !d.active_alerts) return false;
      if (!s) return true;
      const t = d.telemetry;
      return [d.name, d.group_name, t.app?.current_url, t.system?.model, t.system?.manufacturer, d.ip_address]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(s));
    });
  }, [devices.data, q, group, status]);

  const all = devices.data ?? [];
  const online = all.filter((d) => d.online).length;
  const lowBatt = all.filter(
    (d) => (d.telemetry.battery?.level ?? 100) < 20 && !d.telemetry.battery?.charging,
  ).length;
  const alerts = all.reduce((n, d) => n + d.active_alerts, 0);

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const setViewP = (v: 'grid' | 'table') => {
    setView(v);
    localStorage.setItem('kh.view', v);
  };

  const moveToGroup = async (gid: string) => {
    if (!gid) return;
    const ids = [...selected];
    try {
      if (gid === 'none') {
        await Promise.all(ids.map((id) => api.patch(`/api/devices/${id}`, { group_id: null })));
      } else {
        await api.post(`/api/groups/${gid}/members`, { device_ids: ids });
      }
      toast(`Moved ${ids.length} device(s)`);
      devices.reload();
      groups.reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  };

  return (
    <>
      <PageHead title="Devices" sub={`${all.length} enrolled · ${online} online`}>
        {isAdmin && (
          <button className="btn" onClick={() => setShelly(true)}>
            Add Shelly panel
          </button>
        )}
        {isAdmin && (
          <button className="btn primary" onClick={() => setEnroll(true)}>
            <Icon name="plus" /> Add device
          </button>
        )}
      </PageHead>

      <div className="stats">
        <Stat label="Online" value={online} of={all.length} />
        <Stat label="Offline" value={all.length - online} />
        <Stat label="Low battery" value={lowBatt} />
        <Stat label="Active alerts" value={alerts} link="/alerts" />
      </div>

      <div className="row" style={{ marginBottom: 14 }}>
        <input
          className="search"
          placeholder="Search name, URL, model, IP…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          style={{ width: 'auto' }}
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          aria-label="Group"
        >
          <option value="">All groups</option>
          <option value="none">No group</option>
          {(groups.data ?? []).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <select
          style={{ width: 'auto' }}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Status"
        >
          <option value="">Any status</option>
          <option value="online">Online</option>
          <option value="offline">Offline</option>
          <option value="alerts">With alerts</option>
        </select>
        <div style={{ flex: 1 }} />
        {isAdmin && list.length > 0 && (
          <button
            className="btn sm"
            onClick={() => setSelected(selected.size ? new Set() : new Set(list.map((d) => d.id)))}
          >
            {selected.size ? 'Clear selection' : 'Select all'}
          </button>
        )}
        <div className="row" style={{ gap: 2 }}>
          <button className={`btn sm ${view === 'grid' ? 'primary' : ''}`} onClick={() => setViewP('grid')}>
            Cards
          </button>
          <button className={`btn sm ${view === 'table' ? 'primary' : ''}`} onClick={() => setViewP('table')}>
            Table
          </button>
        </div>
      </div>

      <ErrorBox error={devices.error} />
      {devices.loading && !devices.data ? (
        <Loading />
      ) : all.length === 0 ? (
        <div className="card">
          <Empty title="No devices yet">
            <p>
              Enroll a tablet running the FreeKiosk app: scan a QR code from its Cloud Management settings.
            </p>
            {isAdmin && (
              <button className="btn primary" onClick={() => setEnroll(true)}>
                <Icon name="plus" /> Add device
              </button>
            )}
          </Empty>
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <Empty title="No device matches these filters" />
        </div>
      ) : view === 'grid' ? (
        <div className="device-grid">
          {list.map((d) => (
            <DeviceCard
              key={d.id}
              d={d}
              selectable={isAdmin}
              selected={selected.has(d.id)}
              onToggle={() => toggle(d.id)}
            />
          ))}
        </div>
      ) : (
        <DeviceTable list={list} selectable={isAdmin} selected={selected} onToggle={toggle} />
      )}

      {selected.size > 0 && (
        <div className="bulkbar">
          <b>{selected.size} selected</b>
          <button className="btn sm" onClick={() => setBulkCmd(true)}>
            Send command…
          </button>
          <button className="btn sm" onClick={() => setBulkMaint(true)}>
            <Icon name="wrench" size={14} /> Maintenance…
          </button>
          <select
            value=""
            onChange={(e) => void moveToGroup(e.target.value)}
            aria-label="Move to group"
            style={{ height: 28, minHeight: 28, padding: '0 8px' }}
          >
            <option value="">Move to group…</option>
            <option value="none">(No group)</option>
            {(groups.data ?? []).map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <div style={{ flex: 1 }} />
          <button className="btn sm" onClick={() => setSelected(new Set())}>
            Done
          </button>
        </div>
      )}

      {bulkCmd && (
        <Modal title={`Command for ${selected.size} device(s)`} onClose={() => setBulkCmd(false)} wide>
          <CommandPanel
            target={{ device_ids: [...selected], label: `${selected.size} devices` }}
            onSent={() => setBulkCmd(false)}
          />
        </Modal>
      )}
      {bulkMaint && (
        <MaintenanceDialog
          deviceIds={[...selected]}
          label={`${selected.size} device(s)`}
          onClose={() => setBulkMaint(false)}
          onDone={devices.reload}
        />
      )}
      {enroll && <EnrollDialog onClose={() => setEnroll(false)} />}
      {shelly && <AddShellyDialog onClose={() => setShelly(false)} />}
    </>
  );
}

function Stat({ label, value, of, link }: { label: string; value: number; of?: number; link?: string }) {
  const body = (
    <div className="card stat">
      <div className="label">{label}</div>
      <div className="value">
        {value}
        {of !== undefined && <small> / {of}</small>}
      </div>
    </div>
  );
  return link ? (
    <Link to={link} style={{ color: 'inherit', textDecoration: 'none' }}>
      {body}
    </Link>
  ) : (
    body
  );
}

function NetInfo({ d }: { d: Device }) {
  const n = d.telemetry.network;
  if (n?.ethernet_connected) {
    return (
      <span title="Ethernet">
        <Icon name="ethernet" className="metric-ic" /> Ethernet
      </span>
    );
  }
  if (n?.wifi_signal_dbm != null || n?.wifi_ssid) {
    return (
      <span title={`${n?.wifi_ssid ?? ''} ${n?.wifi_signal_dbm ?? ''} dBm`}>
        <SignalBars dbm={n?.wifi_signal_dbm} /> {n?.wifi_ssid ?? 'Wi-Fi'}
      </span>
    );
  }
  return null;
}

function DeviceCard({
  d,
  selectable,
  selected,
  onToggle,
}: {
  d: Device;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  const t = d.telemetry;
  const nav = useNavigate();
  return (
    <div className={`card device-card ${selected ? 'selected' : ''}`}>
      {selectable && (
        <label className="select" title="Select">
          <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Select ${d.name}`} />
        </label>
      )}
      <Link
        to={`/devices/${d.id}`}
        className={`thumb ${d.online ? '' : 'offline'}`}
        aria-label={`Open ${d.name}`}
      >
        {d.screenshot_id ? (
          <img src={`/api/screenshots/${d.screenshot_id}`} alt={`Screen of ${d.name}`} loading="lazy" />
        ) : (
          <Icon name="screen" size={36} />
        )}
      </Link>
      <div className="body" onClick={() => nav(`/devices/${d.id}`)} style={{ cursor: 'pointer' }}>
        <div className="name">
          <span className="ellipsis" style={{ flex: 1 }}>
            {d.name}
          </span>
          {d.active_alerts > 0 && (
            <span className="badge critical" title="Active alerts">
              <Icon name="alert" size={12} />
              {d.active_alerts}
            </span>
          )}
          <MaintenanceBadge d={d} />
          <OnlineBadge online={d.online} removing={d.force_unenroll} />
        </div>
        <div className="url ellipsis" title={t.app?.current_url}>
          {shortUrl(t.app?.current_url)}
        </div>
        <div className="metrics">
          {t.battery ? (
            <Battery level={t.battery.level} charging={t.battery.charging} />
          ) : (
            <span className="faint">Mains</span>
          )}
          <NetInfo d={d} />
          <span title="Screen">
            <Icon name="screen" className="metric-ic" />
            {t.display?.screen_on === false ? 'Off' : 'On'}
          </span>
        </div>
        <div className="metrics">
          {d.group_name && <span className="badge">{d.group_name}</span>}
          <span>{d.online ? `seen ${ago(d.last_seen_at)}` : `last seen ${ago(d.last_seen_at)}`}</span>
          {d.pending_commands > 0 && <span className="badge accent">{d.pending_commands} pending</span>}
        </div>
      </div>
    </div>
  );
}

function DeviceTable({
  list,
  selectable,
  selected,
  onToggle,
}: {
  list: Device[];
  selectable: boolean;
  selected: Set<string>;
  onToggle: (id: string) => void;
}) {
  return (
    <div className="card table-wrap">
      <table>
        <thead>
          <tr>
            {selectable && <th />}
            <th>Device</th>
            <th>Status</th>
            <th>Battery</th>
            <th>Network</th>
            <th>Screen</th>
            <th>URL</th>
            <th>Storage</th>
            <th>App</th>
            <th>Last seen</th>
          </tr>
        </thead>
        <tbody>
          {list.map((d) => {
            const t = d.telemetry;
            return (
              <tr key={d.id}>
                {selectable && (
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.has(d.id)}
                      onChange={() => onToggle(d.id)}
                      aria-label={`Select ${d.name}`}
                    />
                  </td>
                )}
                <td>
                  <Link to={`/devices/${d.id}`}>
                    <b>{d.name}</b>
                  </Link>
                  <div className="faint small">{d.group_name ?? '—'}</div>
                </td>
                <td>
                  <span className="row" style={{ gap: 6 }}>
                    <OnlineBadge online={d.online} removing={d.force_unenroll} />
                    <MaintenanceBadge d={d} />
                  </span>
                </td>
                <td>{t.battery ? <Battery level={t.battery.level} charging={t.battery.charging} /> : '—'}</td>
                <td className="nowrap">
                  <NetInfo d={d} />
                  <div className="faint small">{t.network?.ip_address}</div>
                </td>
                <td>{t.display?.screen_on === false ? 'Off' : t.display ? 'On' : '—'}</td>
                <td className="ellipsis" style={{ maxWidth: 220 }} title={t.app?.current_url}>
                  {shortUrl(t.app?.current_url)}
                </td>
                <td className="nowrap">{mb(t.system?.free_storage_mb)} free</td>
                <td className="nowrap">{t.system?.app_version ?? '—'}</td>
                <td className="nowrap">{ago(d.last_seen_at)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface EnrollResult {
  token: string;
  server_url: string;
  qr_svg: string;
  adb_command: string;
  provisioning_payload?: string;
  provisioning_qr_svg?: string;
}

interface ApkRow {
  id: number;
  package_name: string;
  version_name: string;
  filename: string;
}

export function EnrollDialog({ onClose, groupId }: { onClose: () => void; groupId?: number }) {
  const groups = useApi<Group[]>('/api/groups');
  const profiles = useApi<Profile[]>('/api/profiles');
  const info = useApi<{ public_url: string; https: boolean }>('/api/info');
  const [label, setLabel] = useState('');
  const [gid, setGid] = useState(groupId ? String(groupId) : '');
  const [pid, setPid] = useState('');
  const [hours, setHours] = useState(24);
  const [uses, setUses] = useState('1');
  const [res, setRes] = useState<EnrollResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Factory-reset setup QR (Device Owner)
  const apks = useApi<ApkRow[]>('/api/apks');
  const fkApks = (apks.data ?? []).filter((a) => a.package_name === 'com.freekiosk');
  const [setup, setSetup] = useState(false);
  const [apkSrc, setApkSrc] = useState<'upload' | 'url'>('upload');
  const [apkId, setApkId] = useState('');
  const [apkUrl, setApkUrl] = useState('');
  const [checksum, setChecksum] = useState('');
  const [ssid, setSsid] = useState('');
  const [wifiPw, setWifiPw] = useState('');
  const [wifiSec, setWifiSec] = useState<'WPA' | 'WEP' | 'NONE'>('WPA');
  const [keepApps, setKeepApps] = useState(false);
  const [view, setView] = useState<'app' | 'setup'>('app');

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setRes(
        await api.post<EnrollResult>('/api/enrollment-tokens', {
          label,
          hours,
          max_uses: uses === '' ? null : Number(uses),
          group_id: gid ? Number(gid) : null,
          profile_id: pid ? Number(pid) : null,
          provisioning: setup
            ? {
                apk_id: apkSrc === 'upload' && apkId ? Number(apkId) : null,
                apk_url: apkSrc === 'url' ? apkUrl : null,
                apk_checksum: apkSrc === 'url' ? checksum : null,
                wifi_ssid: ssid,
                wifi_password: wifiPw,
                wifi_security: wifiSec,
                leave_system_apps: keepApps,
              }
            : null,
        }),
      );
      setView(setup ? 'setup' : 'app');
    } catch (err: any) {
      setError(err.message);
    }
  };

  const localhost = info.data && /\/\/(localhost|127\.)/.test(info.data.public_url);

  return (
    <Modal title="Add a device" onClose={onClose} wide={!!res || setup}>
      {!res ? (
        <form className="stack" onSubmit={create}>
          <p className="muted" style={{ margin: 0 }}>
            Create an enrollment code, then scan its QR code from the tablet (FreeKiosk → Settings → Advanced
            → Cloud Management → scan).
          </p>
          {localhost && (
            <div className="warn-box small">
              PUBLIC_URL is <b>{info.data!.public_url}</b>: a tablet cannot reach "localhost". Set PUBLIC_URL
              to this server's LAN address.
            </div>
          )}
          <ErrorBox error={error} />
          <label className="field">
            Label <span className="hint">optional, e.g. "Reception tablets"</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <div className="form-grid">
            <label className="field">
              Put in group
              <select value={gid} onChange={(e) => setGid(e.target.value)}>
                <option value="">No group</option>
                {(groups.data ?? []).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Apply profile
              <select value={pid} onChange={(e) => setPid(e.target.value)}>
                <option value="">None</option>
                {(profiles.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Valid for (hours)
              <input
                type="number"
                min={1}
                max={8760}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              />
            </label>
            <label className="field">
              Uses <span className="hint">empty = unlimited</span>
              <input type="number" min={1} value={uses} onChange={(e) => setUses(e.target.value)} />
            </label>
          </div>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={setup} onChange={(e) => setSetup(e.target.checked)} />
            <span>
              Also make a <b>factory-reset setup QR</b>{' '}
              <span className="hint">
                installs FreeKiosk as Device Owner and enrolls it, from Android's setup wizard
              </span>
            </span>
          </label>
          {setup && (
            <div className="stack" style={{ paddingLeft: 24 }}>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className={`btn sm ${apkSrc === 'upload' ? 'primary' : ''}`}
                  onClick={() => setApkSrc('upload')}
                >
                  FreeKiosk APK uploaded here
                </button>
                <button
                  type="button"
                  className={`btn sm ${apkSrc === 'url' ? 'primary' : ''}`}
                  onClick={() => setApkSrc('url')}
                >
                  APK URL + checksum
                </button>
              </div>
              {apkSrc === 'upload' ? (
                fkApks.length === 0 ? (
                  <div className="warn-box small">
                    No FreeKiosk APK uploaded yet. Download the release APK from the FreeKiosk GitHub releases
                    page and upload it in <Link to="/apks">Apps (APK)</Link>; KioskHub then serves it to the
                    setup wizard and fills in its checksum.
                  </div>
                ) : (
                  <label className="field">
                    FreeKiosk version
                    <select value={apkId} onChange={(e) => setApkId(e.target.value)} required>
                      <option value="">Choose…</option>
                      {fkApks.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.version_name || a.filename}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              ) : (
                <div className="form-grid">
                  <label className="field">
                    APK download URL
                    <input
                      type="url"
                      value={apkUrl}
                      onChange={(e) => setApkUrl(e.target.value)}
                      placeholder="https://github.com/…/freekiosk-v2.1.0.apk"
                      required
                    />
                  </label>
                  <label className="field">
                    Checksum <span className="hint">SHA-256, base64url</span>
                    <input
                      className="mono"
                      value={checksum}
                      onChange={(e) => setChecksum(e.target.value)}
                      required
                      pattern="[A-Za-z0-9_-]{43}"
                    />
                  </label>
                </div>
              )}
              <div className="form-grid">
                <label className="field">
                  Wi-Fi name <span className="hint">optional</span>
                  <input value={ssid} onChange={(e) => setSsid(e.target.value)} />
                </label>
                {ssid && (
                  <>
                    <label className="field">
                      Security
                      <select value={wifiSec} onChange={(e) => setWifiSec(e.target.value as typeof wifiSec)}>
                        <option value="WPA">WPA / WPA2</option>
                        <option value="WEP">WEP</option>
                        <option value="NONE">Open</option>
                      </select>
                    </label>
                    {wifiSec !== 'NONE' && (
                      <label className="field">
                        Wi-Fi password
                        <input
                          type="password"
                          value={wifiPw}
                          onChange={(e) => setWifiPw(e.target.value)}
                          autoComplete="off"
                        />
                      </label>
                    )}
                  </>
                )}
              </div>
              <label className="row small" style={{ gap: 6 }}>
                <input type="checkbox" checked={keepApps} onChange={(e) => setKeepApps(e.target.checked)} />
                Keep the manufacturer's system apps enabled
              </label>
              {!info.data?.https && (
                <div className="faint small">
                  PUBLIC_URL is http: the setup wizard checks the APK against its checksum, but some Android
                  builds only download over https.
                </div>
              )}
            </div>
          )}
          <div className="warn-box small">
            Enrolling resets the tablet's local FreeKiosk settings; it then takes its configuration from here.
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" type="button" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary">Create code</button>
          </div>
        </form>
      ) : (
        <div className="stack">
          {res.provisioning_qr_svg && (
            <div className="row" style={{ gap: 6 }}>
              <button
                className={`btn sm ${view === 'setup' ? 'primary' : ''}`}
                onClick={() => setView('setup')}
              >
                New / factory-reset tablet
              </button>
              <button className={`btn sm ${view === 'app' ? 'primary' : ''}`} onClick={() => setView('app')}>
                FreeKiosk already installed
              </button>
            </div>
          )}
          {view === 'setup' && res.provisioning_qr_svg ? (
            <div className="grid two" style={{ alignItems: 'start' }}>
              <div className="qr large" dangerouslySetInnerHTML={{ __html: res.provisioning_qr_svg }} />
              <div className="stack small">
                <h3 style={{ margin: 0 }}>On a new or factory-reset tablet</h3>
                <ol style={{ margin: 0, paddingLeft: 18 }}>
                  <li>On the first setup screen (language / "Hi there"), tap the same spot 6 times.</li>
                  <li>The QR reader opens (it may first ask to connect to Wi-Fi). Scan this code.</li>
                  <li>
                    Android downloads FreeKiosk, makes it <b>Device Owner</b> and finishes setup. FreeKiosk
                    then enrolls itself here.
                  </li>
                </ol>
                <div className="warn-box">
                  This code contains the enrollment code
                  {ssid && wifiSec !== 'NONE' ? ' and the Wi-Fi password' : ''} in plain text. Treat a
                  printout like a password.
                </div>
                <div className="faint">
                  Device Owner can only be set during the initial setup, so the tablet must be new or factory
                  reset. Some devices (e.g. Amazon Fire) don't support it.
                </div>
                <details>
                  <summary>Payload</summary>
                  <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                    {JSON.stringify(JSON.parse(res.provisioning_payload ?? '{}'), null, 2)}
                  </pre>
                </details>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn primary" onClick={onClose}>
                    Done
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid two" style={{ alignItems: 'start' }}>
              <div className="stack">
                <div className="qr" dangerouslySetInnerHTML={{ __html: res.qr_svg }} />
                <div className="token-code">{res.token}</div>
              </div>
              <div className="stack small">
                <div>
                  <h3>On the tablet</h3>
                  <ol style={{ margin: 0, paddingLeft: 18 }}>
                    <li>Open FreeKiosk settings (tap the corner 5 times, enter the PIN).</li>
                    <li>
                      Go to <b>Advanced → Cloud Management</b>.
                    </li>
                    <li>
                      Tap the QR icon and scan this code. It fills both the server address and the code.
                    </li>
                    <li>Tap Enroll. The device appears here within seconds.</li>
                  </ol>
                </div>
                <div>
                  <h3>Or type it in</h3>
                  <dl className="kv">
                    <dt>Server</dt>
                    <dd className="mono">{res.server_url}</dd>
                    <dt>Code</dt>
                    <dd className="mono">{res.token}</dd>
                  </dl>
                </div>
                <div>
                  <h3>Or over ADB</h3>
                  <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{res.adb_command}</pre>
                </div>
                <div className="muted">The code is shown only now. It stays valid for {hours} hours.</div>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn primary" onClick={onClose}>
                    Done
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
