import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type Command, type DeviceDetail, type Group, type Profile } from '../api';
import { PageHead, useAuth } from '../App';
import { ago, brightnessPct, dateTime, duration, mb, shortUrl } from '../format';
import { useApi, useLive, useTick } from '../hooks';
import {
  Battery,
  CommandStatus,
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
import { LineChart, type Point } from '../components/Chart';
import { ShellyPanel } from '../components/Shelly';
import { COMMAND_BY_TYPE } from '../../../src/shared/commands';

type Tab = 'overview' | 'live' | 'commands' | 'history' | 'screenshots' | 'config' | 'activity' | 'settings';

export function DevicePage() {
  useTick(10000);
  const { id } = useParams();
  const { isAdmin } = useAuth();
  const [maint, setMaint] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const dev = useApi<DeviceDetail>(`/api/devices/${id}`, {
    live: (e) =>
      (e.type === 'device' || e.type === 'screenshot' || e.type === 'command') &&
      (e.id === id || e.deviceId === id),
    pollMs: 30000,
  });
  const nav = useNavigate();
  useLive(
    (e) => e.type === 'device_removed' && e.id === id,
    () => nav('/'),
  );

  if (dev.error && !dev.data) return <ErrorBox error={dev.error} />;
  if (!dev.data) return <Loading />;
  const d = dev.data;
  const t = d.telemetry;
  if (d.kind === 'shelly') return <ShellyPanel d={d} isAdmin={isAdmin} />;

  const tabs: [Tab, string][] = [
    ['overview', 'Overview'],
    ['live', 'Live view'],
    ['commands', isAdmin ? 'Control' : 'Commands'],
    ['history', 'History'],
    ['screenshots', 'Screenshots'],
    ['config', 'Configuration'],
    ['activity', 'Activity'],
    ...(isAdmin ? ([['settings', 'Settings']] as [Tab, string][]) : []),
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
            <OnlineBadge online={d.online} removing={d.force_unenroll} />
            <MaintenanceBadge d={d} />
            <span>
              {[t.system?.manufacturer, t.system?.model].filter(Boolean).join(' ')} · seen{' '}
              {ago(d.last_seen_at)}
            </span>
            {d.group_name && <span className="badge">{d.group_name}</span>}
            {!d.config_in_sync && <span className="badge accent">Config update pending</span>}
          </span>
        }
      >
        {isAdmin && (
          <button
            className={`btn ${d.maintenance ? 'warning-btn' : ''}`}
            onClick={() => setMaint(true)}
            title={d.maintenance ? `Showing: ${d.maintenance.message}` : 'Show a message instead of the page'}
          >
            <Icon name="wrench" /> {d.maintenance ? 'In maintenance' : 'Maintenance'}
          </button>
        )}
        {isAdmin && <ScreenshotButton deviceId={d.id} />}
      </PageHead>
      {maint && (
        <MaintenanceDialog
          deviceIds={[d.id]}
          label={d.name}
          current={d.maintenance}
          onClose={() => setMaint(false)}
          onDone={dev.reload}
        />
      )}

      <div className="tabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            className={tab === k ? 'active' : ''}
            onClick={() => setTab(k)}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === 'overview' && <Overview d={d} isAdmin={isAdmin} goShots={() => setTab('screenshots')} />}
      {tab === 'live' && <LiveView d={d} isAdmin={isAdmin} />}
      {tab === 'commands' && <Commands d={d} isAdmin={isAdmin} />}
      {tab === 'history' && <History id={d.id} />}
      {tab === 'screenshots' && <Screenshots id={d.id} isAdmin={isAdmin} />}
      {tab === 'config' && <Config d={d} isAdmin={isAdmin} reload={dev.reload} />}
      {tab === 'activity' && <Activity id={d.id} />}
      {tab === 'settings' && isAdmin && <Settings d={d} reload={dev.reload} />}
    </>
  );
}

function ScreenshotButton({ deviceId }: { deviceId: string }) {
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await api.post('/api/commands', { type: 'screenshot', device_ids: [deviceId] });
          toast('Screenshot requested — it arrives with the next heartbeat');
        } catch (e: any) {
          toast(e.message, true);
        } finally {
          setTimeout(() => setBusy(false), 3000);
        }
      }}
    >
      <Icon name="camera" /> Screenshot
    </button>
  );
}

function Overview({ d, isAdmin, goShots }: { d: DeviceDetail; isAdmin: boolean; goShots: () => void }) {
  const t = d.telemetry;
  const n = t.network ?? {};
  const bp = brightnessPct(t.display?.brightness);
  return (
    <div className="grid two" style={{ alignItems: 'start' }}>
      <div className="stack">
        <div className="card">
          <div className="card-head">
            <h2>Screen</h2>
            <div className="spacer" />
            {d.screenshot_at && <span className="muted small">{ago(d.screenshot_at)}</span>}
          </div>
          <div className="card-body">
            {d.screenshot_id ? (
              <button
                onClick={goShots}
                style={{ border: 0, padding: 0, background: 'none', cursor: 'pointer', width: '100%' }}
              >
                <img
                  className="shot-main"
                  src={`/api/screenshots/${d.screenshot_id}`}
                  alt="Latest screenshot"
                />
              </button>
            ) : (
              <div className="empty small">
                No screenshot yet{isAdmin ? ' — use the Screenshot button.' : '.'}
              </div>
            )}
          </div>
        </div>
        {isAdmin && (
          <div className="card">
            <div className="card-head">
              <h2>Quick actions</h2>
            </div>
            <div className="card-body">
              <CommandPanel
                compact
                target={{ device_ids: [d.id], label: d.name }}
                exclude={COMMAND_QUICK_EXCLUDE}
              />
            </div>
          </div>
        )}
      </div>
      <div className="stack">
        <div className="card card-body">
          <h2>Status</h2>
          <dl className="kv">
            <dt>Status</dt>
            <dd>
              <OnlineBadge online={d.online} />{' '}
              <span className="muted small">last heartbeat {dateTime(d.last_seen_at)}</span>
            </dd>
            <dt>Battery</dt>
            <dd>
              {t.battery ? (
                <Battery level={t.battery.level} charging={t.battery.charging} />
              ) : (
                'No battery (mains powered)'
              )}
            </dd>
            <dt>Network</dt>
            <dd>
              {n.ethernet_connected ? (
                'Ethernet'
              ) : n.wifi_ssid || n.wifi_signal_dbm != null ? (
                <span className="row" style={{ gap: 6 }}>
                  <SignalBars dbm={n.wifi_signal_dbm} /> {n.wifi_ssid ?? 'Wi-Fi'}{' '}
                  {n.wifi_signal_dbm != null && <span className="muted">{n.wifi_signal_dbm} dBm</span>}
                </span>
              ) : n.cellular_connected ? (
                `Mobile${n.cellular_carrier ? ` (${n.cellular_carrier})` : ''}`
              ) : (
                '—'
              )}
            </dd>
            <dt>IP address</dt>
            <dd className="mono">{n.ip_address ?? '—'}</dd>
            <dt>Screen</dt>
            <dd>
              {t.display?.screen_on === false ? 'Off' : t.display ? 'On' : '—'}
              {bp !== null && <span className="muted"> · brightness {bp}%</span>}
            </dd>
            <dt>Showing</dt>
            <dd>
              {t.app?.current_url ? (
                <a href={t.app.current_url} target="_blank" rel="noreferrer noopener">
                  {shortUrl(t.app.current_url)}
                </a>
              ) : (
                '—'
              )}
            </dd>
            <dt>Kiosk lock</dt>
            <dd>{t.app?.kiosk_mode ? 'On' : t.app ? 'Off' : '—'}</dd>
            <dt>Device Owner</dt>
            <dd>
              {t.app?.device_owner ? 'Yes' : t.app ? 'No (reboot, screen off and APK installs need it)' : '—'}
            </dd>
            <dt>Free storage</dt>
            <dd>{mb(t.system?.free_storage_mb)}</dd>
            <dt>Free memory</dt>
            <dd>{mb(t.system?.free_memory_mb)}</dd>
            <dt>Uptime</dt>
            <dd>{duration(t.system?.uptime_seconds)}</dd>
          </dl>
        </div>
        <div className="card card-body">
          <h2>Device</h2>
          <dl className="kv">
            <dt>Model</dt>
            <dd>{[t.system?.manufacturer, t.system?.model].filter(Boolean).join(' ') || '—'}</dd>
            <dt>Android</dt>
            <dd>{t.system?.android_version ?? d.info?.android_version ?? '—'}</dd>
            <dt>App version</dt>
            <dd>{t.system?.app_version ?? d.info?.app_version ?? '—'}</dd>
            <dt>Form factor</dt>
            <dd>{t.system?.form_factor ?? '—'}</dd>
            <dt>Time zone</dt>
            <dd>{t.system?.timezone ?? '—'}</dd>
            <dt>Android ID</dt>
            <dd className="mono">{d.android_id ?? '—'}</dd>
            <dt>Enrolled</dt>
            <dd>{dateTime(d.enrolled_at)}</dd>
            <dt>Profile</dt>
            <dd>{d.profile_name ?? '—'}</dd>
            <dt>Capabilities</dt>
            <dd className="small">{(t.app?.capabilities ?? []).join(', ') || '—'}</dd>
          </dl>
        </div>
      </div>
    </div>
  );
}

const COMMAND_QUICK_EXCLUDE = [
  'execute_js',
  'launch_app',
  'add_wifi_network',
  'install_apk',
  'set_pin',
  'push_config',
  'play_sound',
  'audio_stop',
  'screensaver_on',
  'screensaver_off',
  'clear_cache',
  'kiosk_unlock',
  'kiosk_lock',
];

function CommandLog({ deviceId }: { deviceId: string }) {
  const cmds = useApi<Command[]>(`/api/commands?device_id=${deviceId}&limit=100`, {
    live: (e) => e.type === 'command' && e.deviceId === deviceId,
  });
  const { toast } = useUi();
  const { isAdmin } = useAuth();
  if (!cmds.data) return <Loading />;
  if (!cmds.data.length) return <div className="empty small">No command sent yet.</div>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Command</th>
            <th>Status</th>
            <th>By</th>
            <th>Sent</th>
            <th>Result</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {cmds.data.map((c) => (
            <tr key={c.id}>
              <td>
                <b>{COMMAND_BY_TYPE[c.type]?.label ?? c.type}</b>
                {Object.keys(c.params ?? {}).length > 0 && (
                  <div className="faint small ellipsis" style={{ maxWidth: 260 }}>
                    {Object.entries(c.params)
                      .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
                      .join(', ')}
                  </div>
                )}
              </td>
              <td>
                <CommandStatus status={c.status} error={c.error_message} />
              </td>
              <td className="small muted">{c.created_by ?? c.source}</td>
              <td className="small nowrap">{ago(c.created_at)}</td>
              <td className="small" style={{ maxWidth: 280 }}>
                {c.error_message ? (
                  <span style={{ color: 'var(--critical-text)' }}>{c.error_message}</span>
                ) : c.completed_at ? (
                  `after ${Math.max(0, Math.round((new Date(c.completed_at).getTime() - new Date(c.created_at).getTime()) / 1000))} s`
                ) : (
                  ''
                )}
              </td>
              <td>
                {isAdmin && c.status === 'pending' && (
                  <button
                    className="btn sm ghost"
                    onClick={() =>
                      api
                        .post(`/api/commands/${c.id}/cancel`)
                        .then(cmds.reload)
                        .catch((e) => toast(e.message, true))
                    }
                  >
                    Cancel
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Commands({ d, isAdmin }: { d: DeviceDetail; isAdmin: boolean }) {
  return (
    <div className="stack">
      {isAdmin && (
        <div className="card card-body">
          <CommandPanel target={{ device_ids: [d.id], label: d.name }} />
          {!d.online && (
            <div className="warn-box small" style={{ marginTop: 12 }}>
              This device is offline: commands wait until it comes back (they expire after an hour).
            </div>
          )}
        </div>
      )}
      <div className="card">
        <div className="card-head">
          <h2>Command history</h2>
        </div>
        <CommandLog deviceId={d.id} />
      </div>
    </div>
  );
}

interface Sample {
  ts: string;
  battery: number | null;
  wifi_dbm: number | null;
  free_storage_mb: number | null;
  free_memory_mb: number | null;
  uptime_s: number | null;
  brightness: number | null;
  screen_on: boolean | null;
}

function History({ id }: { id: string }) {
  const [hours, setHours] = useState(24);
  const h = useApi<Sample[]>(`/api/devices/${id}/history?hours=${hours}`, { pollMs: 60000 });
  const series = useMemo(() => {
    const rows = h.data ?? [];
    const now = Date.now();
    // Anchor the time axis on the selected window so gaps at either end are visible.
    const head: Point = { t: now - hours * 3600_000, v: null };
    const tail: Point = { t: now, v: null };
    const pick = (f: (s: Sample) => number | null): Point[] => [
      head,
      ...rows.map((s) => ({ t: new Date(s.ts).getTime(), v: f(s) })),
      tail,
    ];
    return {
      battery: pick((s) => s.battery),
      wifi: pick((s) => s.wifi_dbm),
      storage: pick((s) => s.free_storage_mb),
      memory: pick((s) => s.free_memory_mb),
      uptime: pick((s) => (s.uptime_s == null ? null : s.uptime_s / 3600)),
      brightness: pick((s) =>
        s.brightness == null ? null : s.brightness <= 1 ? s.brightness * 100 : s.brightness,
      ),
    };
  }, [h.data, hours]);

  const hasBattery = (h.data ?? []).some((s) => s.battery !== null);
  const hasWifi = (h.data ?? []).some((s) => s.wifi_dbm !== null);
  return (
    <div className="stack">
      <div className="row">
        {[
          [6, '6 h'],
          [24, '24 h'],
          [24 * 7, '7 days'],
          [24 * 30, '30 days'],
        ].map(([v, l]) => (
          <button
            key={v}
            className={`btn sm ${hours === v ? 'primary' : ''}`}
            onClick={() => setHours(v as number)}
          >
            {l}
          </button>
        ))}
        <span className="muted small">
          One sample per minute while online; gaps mean the device was offline.
        </span>
      </div>
      <ErrorBox error={h.error} />
      <div className="grid two">
        {hasBattery && <LineChart title="Battery" points={series.battery} unit="%" yMin={0} yMax={100} />}
        <LineChart
          title="Uptime"
          points={series.uptime}
          fmt={(v) => (v >= 48 ? `${(v / 24).toFixed(1)} d` : `${v.toFixed(1)} h`)}
          yMin={0}
        />
        {hasWifi && (
          <LineChart title="Wi-Fi signal" points={series.wifi} fmt={(v) => `${Math.round(v)} dBm`} />
        )}
        <LineChart title="Free storage" points={series.storage} fmt={(v) => mb(v)} />
        <LineChart title="Free memory" points={series.memory} fmt={(v) => mb(v)} />
        <LineChart title="Brightness" points={series.brightness} unit="%" yMin={0} yMax={100} />
      </div>
    </div>
  );
}

function Screenshots({ id, isAdmin }: { id: string; isAdmin: boolean }) {
  const shots = useApi<{ id: number; captured_at: string; size: number }[]>(
    `/api/devices/${id}/screenshots`,
    {
      live: (e) => e.type === 'screenshot' && e.deviceId === id,
    },
  );
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => {
    if (shots.data?.length) setSel(shots.data[0].id);
  }, [shots.data]);
  if (!shots.data) return <Loading />;
  const cur = shots.data.find((s) => s.id === sel);
  return (
    <div className="card card-body">
      <div className="row" style={{ marginBottom: 12 }}>
        <span className="muted">
          {shots.data.length ? `Captured ${dateTime(cur?.captured_at)}` : 'No screenshot yet.'}
        </span>
        <div style={{ flex: 1 }} />
        {isAdmin && <ScreenshotButton deviceId={id} />}
        {cur && (
          <a className="btn" href={`/api/screenshots/${cur.id}`} download={`screenshot-${cur.id}.png`}>
            Download
          </a>
        )}
      </div>
      {cur && <img className="shot-main" src={`/api/screenshots/${cur.id}`} alt="Screenshot" />}
      {shots.data.length > 1 && (
        <div className="shot-strip">
          {shots.data.map((s) => (
            <button
              key={s.id}
              className={s.id === sel ? 'active' : ''}
              onClick={() => setSel(s.id)}
              title={dateTime(s.captured_at)}
            >
              <img src={`/api/screenshots/${s.id}`} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Config({ d, isAdmin, reload }: { d: DeviceDetail; isAdmin: boolean; reload: () => void }) {
  const { toast } = useUi();
  const groups = useApi<Group[]>('/api/groups');
  const profiles = useApi<Profile[]>('/api/profiles');
  const [overrides, setOverrides] = useState(() => JSON.stringify(d.overrides ?? {}, null, 2));
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<'reported' | 'effective'>('effective');

  const assign = async (patch: Record<string, unknown>) => {
    try {
      await api.patch(`/api/devices/${d.id}`, patch);
      toast('Saved — the configuration is pushed with the next heartbeat');
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  };

  const saveOverrides = async () => {
    setErr(null);
    let parsed;
    try {
      parsed = JSON.parse(overrides || '{}');
    } catch (e: any) {
      return setErr(`Invalid JSON: ${e.message}`);
    }
    try {
      await api.put(`/api/devices/${d.id}/overrides`, { overrides: parsed });
      toast('Overrides saved and pushed');
      reload();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const makeProfile = async () => {
    const name = window.prompt('Name of the new profile', `${d.name} settings`);
    if (!name) return;
    try {
      await api.post(`/api/profiles/from-device/${d.id}`, { name });
      toast(`Profile "${name}" created from this device`);
    } catch (e: any) {
      toast(e.message, true);
    }
  };

  return (
    <div className="grid two" style={{ alignItems: 'start' }}>
      <div className="stack">
        <div className="card card-body stack">
          <h2 style={{ margin: 0 }}>Assignment</h2>
          <p className="muted small" style={{ margin: 0 }}>
            The configuration pushed to the device is: group profile → device profile → device overrides. Only
            the settings they contain change on the tablet; everything else keeps its value.
          </p>
          <div className="form-grid">
            <label className="field">
              Group
              <select
                disabled={!isAdmin}
                value={d.group_id ?? ''}
                onChange={(e) => void assign({ group_id: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">No group</option>
                {(groups.data ?? []).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} {g.profile_name ? `(profile: ${g.profile_name})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Device profile
              <select
                disabled={!isAdmin}
                value={d.profile_id ?? ''}
                onChange={(e) => void assign({ profile_id: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">None</option>
                {(profiles.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row small">
            <span className={`badge ${d.config_in_sync ? 'good' : 'accent'}`}>
              {d.config_in_sync ? 'In sync' : 'Update pending'}
            </span>
            <span className="muted">
              device config v{d.reported_config_version}, wanted v
              {Math.max(d.desired_version, d.reported_config_version)}
              {d.config_updated_at && ` · last changed ${ago(d.config_updated_at)}`}
            </span>
          </div>
          {isAdmin && (
            <div className="row">
              <button
                className="btn sm"
                onClick={() =>
                  void api.post('/api/commands', { type: 'push_config', device_ids: [d.id] }).then(
                    () => toast('Push queued'),
                    (e) => toast(e.message, true),
                  )
                }
              >
                Push again
              </button>
              <button className="btn sm" onClick={() => void makeProfile()} disabled={!d.reported_config}>
                Create profile from this device
              </button>
            </div>
          )}
        </div>
        <div className="card card-body stack">
          <h2 style={{ margin: 0 }}>Device overrides</h2>
          <p className="muted small" style={{ margin: 0 }}>
            Settings for this device only, in the app's config format (e.g.{' '}
            <code>{'{"general": {"url": "https://…"}}'}</code>). Change URL, brightness and lock commands
            write here.
          </p>
          <textarea
            className="code"
            value={overrides}
            onChange={(e) => setOverrides(e.target.value)}
            readOnly={!isAdmin}
            spellCheck={false}
          />
          <ErrorBox error={err} />
          {isAdmin && (
            <div className="row">
              <button className="btn primary sm" onClick={() => void saveOverrides()}>
                Save and push
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <h2>{view === 'effective' ? 'What KioskHub pushes' : 'What the device reports'}</h2>
          <div className="spacer" />
          <button
            className={`btn sm ${view === 'effective' ? 'primary' : ''}`}
            onClick={() => setView('effective')}
          >
            Pushed
          </button>
          <button
            className={`btn sm ${view === 'reported' ? 'primary' : ''}`}
            onClick={() => setView('reported')}
          >
            Reported
          </button>
        </div>
        <div className="card-body">
          {view === 'effective' && d.pushes_pin && (
            <div className="info-box small" style={{ marginBottom: 8 }}>
              A PIN is also pushed (not shown).
            </div>
          )}
          <pre style={{ maxHeight: 640 }}>
            {JSON.stringify(view === 'effective' ? d.effective_overlay : d.reported_config, null, 2) ??
              'Nothing reported yet'}
          </pre>
          <div className="faint small" style={{ marginTop: 8 }}>
            Secrets (MQTT password, REST key) are not part of this view.
          </div>
        </div>
      </div>
    </div>
  );
}

function Activity({ id }: { id: string }) {
  const a = useApi<any[]>(`/api/activity?device_id=${id}&limit=200`, { live: (e) => e.type === 'activity' });
  if (!a.data) return <Loading />;
  if (!a.data.length) return <div className="card empty">Nothing yet.</div>;
  return (
    <div className="card table-wrap">
      <table>
        <tbody>
          {a.data.map((r) => (
            <tr key={r.id}>
              <td className="nowrap small muted">{dateTime(r.ts)}</td>
              <td>
                <span className="badge">{r.kind}</span>
              </td>
              <td>{r.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Settings({ d, reload }: { d: DeviceDetail; reload: () => void }) {
  const { toast, confirm } = useUi();
  const nav = useNavigate();
  const [name, setName] = useState(d.name);
  const [notes, setNotes] = useState(d.notes);
  const [lanAddr, setLanAddr] = useState(d.lan_address ?? '');
  const [lan, setLan] = useState<{ reachable: boolean; error?: string; status?: number } | null>(null);

  const save = async (patch: Record<string, unknown>, msg = 'Saved') => {
    try {
      await api.patch(`/api/devices/${d.id}`, patch);
      toast(msg);
      reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  };

  const remove = async (now: boolean) => {
    const ok = await confirm(
      now ? 'Delete device now' : 'Unenroll device',
      now
        ? 'The device is deleted from KioskHub immediately. A tablet that is still running keeps trying for 30 minutes, then unenrolls itself.'
        : 'At its next heartbeat the tablet is told to leave: it wipes its FreeKiosk settings and returns to the welcome screen.',
      { danger: true, confirm: now ? 'Delete' : 'Unenroll' },
    );
    if (!ok) return;
    try {
      await api.del(`/api/devices/${d.id}${now ? '?now=1' : ''}`);
      toast(now ? 'Device deleted' : 'Device will unenroll at its next heartbeat');
      if (now) nav('/');
      else reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  };

  return (
    <div className="grid two" style={{ alignItems: 'start' }}>
      <div className="card card-body stack">
        <h2 style={{ margin: 0 }}>Details</h2>
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          Notes
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Location, contact, anything useful"
          />
        </label>
        <div>
          <button className="btn primary sm" onClick={() => void save({ name, notes })}>
            Save
          </button>
        </div>
        <hr style={{ margin: '4px 0' }} />
        <label className="check">
          <input
            type="checkbox"
            checked={d.thumb_auto}
            onChange={(e) => void save({ thumb_auto: e.target.checked })}
          />
          Refresh the thumbnail automatically (a screenshot every ~10 minutes while online)
        </label>
      </div>
      <div className="stack">
        <div className="card card-body stack">
          <h2 style={{ margin: 0 }}>LAN bridge</h2>
          <p className="muted small" style={{ margin: 0 }}>
            Volume and live view have no cloud equivalent in the app. KioskHub uses the tablet's local REST
            API for them, when it is enabled on the tablet and reachable from this server (
            {d.lan_address || d.ip_address || 'IP unknown'}). The REST key is taken from the tablet's own
            report
            {d.has_rest_key ? ' (received).' : ' (none received yet).'}
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={d.lan_bridge}
              onChange={(e) => void save({ lan_bridge: e.target.checked })}
            />
            Allow KioskHub to call this tablet's local REST API
          </label>
          <label className="field">
            LAN address (optional)
            <input
              value={lanAddr}
              onChange={(e) => setLanAddr(e.target.value)}
              placeholder={d.ip_address ? `Reported: ${d.ip_address}` : 'e.g. 192.168.1.50:8080'}
            />
            <span className="muted small">
              Only if the server can't reach the IP the tablet reports, e.g. behind NAT, a port forward or an
              emulator. Host, or host:port.
            </span>
          </label>
          <div>
            <button
              className="btn sm"
              disabled={lanAddr.trim() === (d.lan_address ?? '')}
              onClick={() => void save({ lan_address: lanAddr.trim() || null })}
            >
              Save address
            </button>
          </div>
          <div className="row">
            <button
              className="btn sm"
              onClick={() =>
                void api.get(`/api/devices/${d.id}/lan/status`).then(setLan, (e) => toast(e.message, true))
              }
            >
              Test connection
            </button>
            {lan &&
              (lan.reachable ? (
                <span className="badge good">Reachable</span>
              ) : (
                <span className="badge critical">{lan.error ?? `HTTP ${lan.status}`}</span>
              ))}
          </div>
        </div>
        <AgentCard d={d} save={save} />
        <div className="card card-body stack">
          <h2 style={{ margin: 0 }}>Remove</h2>
          <div className="row">
            <button className="btn danger" onClick={() => void remove(false)} disabled={d.force_unenroll}>
              Unenroll
            </button>
            <button className="btn danger" onClick={() => void remove(true)}>
              Delete now
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── KioskHub Agent ──────────────────────────────────────────────────────────────
interface AgentReport {
  address: string;
  info: {
    version?: string;
    android?: string;
    can_screenshot?: boolean;
    rtsp?: {
      enabled?: boolean;
      running?: boolean;
      port?: number;
      path?: string;
      user?: string;
      error?: string;
    };
  };
  status: {
    foreground_app?: string;
    screen_on?: boolean;
    battery?: { level?: number; charging?: boolean; temperature_c?: number };
    wifi_rssi?: number;
    storage_free_mb?: number;
    memory_free_mb?: number;
    uptime_seconds?: number;
  } | null;
}

/** The agent's front camera stream: its address, and how to add it to Home Assistant. */
function RtspInfo({ d, report }: { d: DeviceDetail; report: AgentReport }) {
  const r = report.info.rtsp!;
  if (!r.enabled) {
    return (
      <p className="small muted" style={{ margin: 0 }}>
        Front camera stream: off. Turn it on in the KioskHub Agent app on the tablet (agent 0.2.0 or later).
      </p>
    );
  }
  // The tablet's own address: the agent address override is often a port forward, not the tablet.
  const host = d.ip_address ?? report.address.split(':')[0];
  const url = `rtsp://${r.user ?? 'kioskhub'}:<agent code>@${host}:${r.port ?? 8554}${r.path ?? '/front'}`;
  return (
    <div className="small stack" style={{ gap: 4 }}>
      <div>
        <b>Front camera stream</b>{' '}
        {r.error ? <span className="badge critical">{r.error}</span> : <span className="badge good">On</span>}
      </div>
      <code className="mono" style={{ wordBreak: 'break-all' }}>
        {url}
      </code>
      <span className="muted">
        H.264 over RTSP (TCP). The password is the agent code shown on the tablet. The camera only runs while
        something watches. In Home Assistant, add it with the Generic Camera integration (stream source), or
        as a go2rtc / Frigate source.
      </span>
    </div>
  );
}

function AgentCard({
  d,
  save,
}: {
  d: DeviceDetail;
  save: (p: Record<string, unknown>, msg?: string) => Promise<void>;
}) {
  const { toast } = useUi();
  const [code, setCode] = useState('');
  const [addr, setAddr] = useState(d.agent_address ?? '');
  const [report, setReport] = useState<AgentReport | null>(null);
  const [testErr, setTestErr] = useState<string | null>(null);
  const [dl, setDl] = useState<{
    available: boolean;
    version?: string;
    url?: string;
    qr_svg?: string;
  } | null>(null);
  const [showDl, setShowDl] = useState(false);
  const [pairQr, setPairQr] = useState<{ url: string; qr_svg: string; expires_at: string } | null>(null);

  const openPairQr = async () => {
    try {
      setPairQr(await api.post(`/api/devices/${d.id}/agent/pair-qr`, {}));
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  // The agent app scanned the code and sent its own: close the QR and check the connection.
  useLive(
    (e) => e.type === 'agent_paired' && e.id === d.id,
    () => {
      setPairQr(null);
      toast('KioskHub Agent paired');
      void test();
    },
    0,
  );

  const test = async () => {
    setTestErr(null);
    setReport(null);
    try {
      setReport(await api.get<AgentReport>(`/api/devices/${d.id}/agent`));
    } catch (e) {
      setTestErr((e as Error).message);
    }
  };
  const st = report?.status;
  return (
    <div className="card card-body stack">
      <h2 style={{ margin: 0 }}>
        KioskHub Agent{' '}
        {d.has_agent ? <span className="badge good">Paired</span> : <span className="badge">Not paired</span>}
      </h2>
      <p className="muted small" style={{ margin: 0 }}>
        An optional companion app for taps anywhere on the screen (FreeKiosk's own screens, Android dialogs,
        other apps), swipes, recent apps and notifications, full-screen live view, an RTSP stream of the front
        camera. Install it on the tablet, switch it on under Accessibility, then enter the code it shows.
      </p>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary sm" onClick={() => void openPairQr()}>
          Pair with QR
        </button>
        <button
          className="btn sm"
          onClick={() => {
            setShowDl(!showDl);
            if (!dl)
              void api.get<typeof dl>('/api/agent-download').then(setDl, (e) => toast(e.message, true));
          }}
        >
          {showDl ? 'Hide download' : 'Get the app'}
        </button>
      </div>
      {pairQr && (
        <Modal title="Pair KioskHub Agent" onClose={() => setPairQr(null)}>
          <div className="stack" style={{ alignItems: 'center', textAlign: 'center' }}>
            <div className="qr" style={{ width: 260 }} dangerouslySetInnerHTML={{ __html: pairQr.qr_svg }} />
            <span className="small">
              On the tablet, open <b>KioskHub Agent</b>, tap <b>Scan pairing QR</b> and point it at this code
              (agent 0.3.0 or later). This closes by itself once it's paired.
            </span>
            <span className="faint small">
              Works once, until{' '}
              {new Date(pairQr.expires_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
            </span>
          </div>
        </Modal>
      )}
      {showDl && dl && (
        <div className="stack" style={{ gap: 6 }}>
          {dl.available ? (
            <>
              <div className="qr" dangerouslySetInnerHTML={{ __html: dl.qr_svg ?? '' }} />
              <span className="small">
                Scan on the tablet, or open <span className="mono">{dl.url}</span> (version {dl.version}).
                Install it, open it, tap <b>Open Accessibility settings</b> and switch on KioskHub Agent. If
                Android greys it out, open the agent's App info › ⋮ › Allow restricted settings first.
              </span>
            </>
          ) : (
            <span className="small muted">
              Upload <span className="mono">kioskhub-agent.apk</span> under Apps (APK) first (build it with{' '}
              <span className="mono">agent/build.sh</span>, or take it from the project's releases). This page
              then shows a QR code to download it on the tablet.
            </span>
          )}
        </div>
      )}
      <label className="field">
        Agent code
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder={d.has_agent ? 'Saved (enter a new one to replace it)' : 'XXXX-XXXX-XXXX-XXXX'}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      <label className="field">
        Agent address (optional)
        <input
          value={addr}
          onChange={(e) => setAddr(e.target.value)}
          placeholder={d.ip_address ? `Default: ${d.ip_address}:8091` : 'e.g. 192.168.1.50:8091'}
        />
      </label>
      <div className="row">
        <button
          className="btn primary sm"
          disabled={!code.trim() && addr.trim() === (d.agent_address ?? '')}
          onClick={() =>
            void save({
              ...(code.trim() ? { agent_key: code.trim() } : {}),
              agent_address: addr.trim() || null,
            }).then(() => setCode(''))
          }
        >
          Save
        </button>
        <button className="btn sm" disabled={!d.has_agent} onClick={() => void test()}>
          Test
        </button>
        {d.has_agent && (
          <button className="btn sm" onClick={() => void save({ agent_key: '' }, 'Agent unpaired')}>
            Unpair
          </button>
        )}
      </div>
      {testErr && <span className="badge critical">{testErr}</span>}
      {report?.info.rtsp && <RtspInfo d={d} report={report} />}
      {report && (
        <div className="small">
          <span className="badge good">Connected</span> {report.address} · agent {report.info.version} ·
          Android {report.info.android}
          {st && (
            <dl className="kv" style={{ marginTop: 8 }}>
              <dt>App in front</dt>
              <dd className="mono">{st.foreground_app || '—'}</dd>
              <dt>Screen</dt>
              <dd>{st.screen_on ? 'On' : 'Off'}</dd>
              {st.battery && (
                <>
                  <dt>Battery temperature</dt>
                  <dd>{st.battery.temperature_c} °C</dd>
                </>
              )}
              {st.wifi_rssi !== undefined && (
                <>
                  <dt>Wi-Fi signal</dt>
                  <dd>{st.wifi_rssi} dBm</dd>
                </>
              )}
            </dl>
          )}
        </div>
      )}
    </div>
  );
}

// ── Live view ───────────────────────────────────────────────────────────────────
/**
 * A near-live picture of the screen, pulled from the tablet's own REST API through the server
 * (LAN bridge), plus its remote keys. The app has no touch injection, so there is no clicking.
 */
const LIVE_IDLE_MS = 10 * 60_000;
const PAD: [string, string][] = [
  ['', ''],
  ['up', '▲'],
  ['', ''],
  ['left', '◀'],
  ['select', 'OK'],
  ['right', '▶'],
  ['', ''],
  ['down', '▼'],
  ['', ''],
];

function LiveView({ d, isAdmin }: { d: DeviceDetail; isAdmin: boolean }) {
  const { toast } = useUi();
  const [running, setRunning] = useState(d.online);
  const [interval, setIntervalMs] = useState(1000);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stamp, setStamp] = useState<{ at: number; ms: number } | null>(null);
  const [text, setText] = useState('');
  const [kbd, setKbd] = useState(false);
  const lastActivity = useRef(Date.now());
  const kick = useRef<() => void>(() => {});

  // Frame loop: next request only after the previous frame arrived (never piles up on a slow tablet).
  useEffect(() => {
    if (!running) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let url: string | null = null;
    const frame = async () => {
      if (stop) return;
      if (document.hidden) {
        timer = setTimeout(frame, 1000);
        return;
      }
      if (Date.now() - lastActivity.current > LIVE_IDLE_MS) {
        setRunning(false);
        return;
      }
      const t0 = performance.now();
      try {
        const res = await fetch(`/api/devices/${d.id}/lan/screenshot`, { cache: 'no-store' });
        if (!res.ok) {
          const j = await res.json().catch(() => null);
          throw new Error(j?.error ?? `HTTP ${res.status}`);
        }
        const next = URL.createObjectURL(await res.blob());
        if (stop) return URL.revokeObjectURL(next);
        if (url) URL.revokeObjectURL(url);
        url = next;
        setSrc(next);
        setError(null);
        setStamp({ at: Date.now(), ms: Math.round(performance.now() - t0) });
      } catch (e) {
        setError((e as Error).message);
      }
      if (!stop) timer = setTimeout(frame, interval);
    };
    kick.current = () => {
      clearTimeout(timer);
      timer = setTimeout(frame, 150);
    };
    void frame();
    return () => {
      stop = true;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [running, interval, d.id]);

  const send = useCallback(
    async (body: {
      key?: string;
      keyboard?: string;
      text?: string;
      tap?: { x: number; y: number };
      long_press?: { x: number; y: number };
      scroll?: { x: number; y: number; dx: number; dy: number };
      global?: string;
    }) => {
      lastActivity.current = Date.now();
      try {
        await api.post(`/api/devices/${d.id}/lan/remote`, body);
        kick.current();
      } catch (e) {
        toast((e as Error).message, true);
      }
    },
    [d.id, toast],
  );

  // Pointer on the picture: a click taps the web page, a drag scrolls it, so does the wheel.
  const imgRef = useRef<HTMLImageElement>(null);
  const press = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const [ripple, setRipple] = useState<{ x: number; y: number; n: number } | null>(null);
  const frac = (e: { clientX: number; clientY: number }) => {
    const r = imgRef.current!.getBoundingClientRect();
    const c = (v: number) => Math.min(1, Math.max(0, v));
    return {
      x: c((e.clientX - r.left) / r.width),
      y: c((e.clientY - r.top) / r.height),
      w: r.width,
      h: r.height,
    };
  };
  const onDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!isAdmin || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const f = frac(e);
    press.current = { x: f.x, y: f.y, px: e.clientX, py: e.clientY };
  };
  const onUp = (e: React.PointerEvent<HTMLImageElement>) => {
    const p = press.current;
    press.current = null;
    if (!p || !isAdmin) return;
    const f = frac(e);
    if (Math.hypot(e.clientX - p.px, e.clientY - p.py) < 8) {
      setRipple({ x: p.x, y: p.y, n: Date.now() });
      void send({ tap: { x: p.x, y: p.y } });
    } else {
      // Like a finger: dragging up moves the content up, i.e. scrolls down.
      void send({ scroll: { x: p.x, y: p.y, dx: p.x - f.x, dy: p.y - f.y } });
    }
  };
  const wheel = useRef({ dx: 0, dy: 0, x: 0.5, y: 0.5, timer: 0 });
  useEffect(() => {
    const el = imgRef.current;
    if (!el || !isAdmin) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const f = frac(e);
      const w = wheel.current;
      w.dx += e.deltaX / f.w;
      w.dy += e.deltaY / f.h;
      w.x = f.x;
      w.y = f.y;
      if (w.timer) return;
      w.timer = window.setTimeout(() => {
        const c = (v: number) => Math.max(-2, Math.min(2, v));
        void send({ scroll: { x: w.x, y: w.y, dx: c(w.dx), dy: c(w.dy) } });
        w.dx = w.dy = 0;
        w.timer = 0;
      }, 150);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isAdmin, send, !!src]);

  // Keyboard control while the screen area has focus.
  const onKey = (e: React.KeyboardEvent) => {
    if (!kbd || !isAdmin) return;
    const map: Record<string, { key?: string; keyboard?: string }> = {
      ArrowUp: { key: 'up' },
      ArrowDown: { key: 'down' },
      ArrowLeft: { key: 'left' },
      ArrowRight: { key: 'right' },
      Enter: { key: 'select' },
      Escape: { key: 'back' },
      Backspace: { keyboard: 'backspace' },
      Tab: { keyboard: 'tab' },
      ' ': { keyboard: 'space' },
    };
    if (map[e.key]) {
      e.preventDefault();
      void send(map[e.key]);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      void send({ text: e.key });
    }
  };

  const fresh = stamp && Date.now() - stamp.at < Math.max(5000, interval * 3);
  return (
    <div className="live-grid">
      <div className="card">
        <div className="card-head">
          <h2>
            Screen{' '}
            {running && fresh && (
              <span className="badge good" style={{ marginLeft: 6 }}>
                ● live
              </span>
            )}
          </h2>
          <div className="row" style={{ gap: 6 }}>
            <select
              aria-label="Refresh rate"
              style={{ width: 'auto' }}
              value={interval}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
            >
              <option value={500}>2 / s</option>
              <option value={1000}>1 / s</option>
              <option value={2000}>every 2 s</option>
              <option value={5000}>every 5 s</option>
            </select>
            <button
              className={`btn sm ${running ? '' : 'primary'}`}
              onClick={() => {
                lastActivity.current = Date.now();
                setRunning(!running);
              }}
            >
              {running ? 'Pause' : 'Start'}
            </button>
          </div>
        </div>
        <div
          className={`live-screen ${kbd ? 'kbd' : ''}`}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerMove={() => (lastActivity.current = Date.now())}
          aria-label="Live screen"
        >
          {src ? (
            <div className="live-img">
              <img
                ref={imgRef}
                src={src}
                alt={`Screen of ${d.name}`}
                draggable={false}
                className={isAdmin ? 'tappable' : undefined}
                style={{ opacity: running ? 1 : 0.5 }}
                onPointerDown={onDown}
                onPointerUp={onUp}
                onPointerCancel={() => (press.current = null)}
                onContextMenu={(e) => {
                  if (!isAdmin || !d.has_agent) return;
                  e.preventDefault();
                  const f = frac(e);
                  setRipple({ x: f.x, y: f.y, n: Date.now() });
                  void send({ long_press: { x: f.x, y: f.y } });
                }}
              />
              {ripple && (
                <span
                  key={ripple.n}
                  className="tap-ripple"
                  style={{ left: `${ripple.x * 100}%`, top: `${ripple.y * 100}%` }}
                />
              )}
            </div>
          ) : (
            <div className="faint small" style={{ padding: 40, textAlign: 'center' }}>
              {running ? 'Connecting…' : 'Paused'}
            </div>
          )}
        </div>
        <div className="card-body small muted" style={{ paddingTop: 8 }}>
          {error ? (
            <ErrorBox
              error={`${error}. Live view needs the tablet's REST API on (Settings › Advanced › REST API) and this server able to reach ${d.lan_address || d.ip_address || 'its IP'} on the LAN. The Screenshot button still works through the cloud (up to 30 s).`}
            />
          ) : stamp ? (
            `Frame ${ago(new Date(stamp.at).toISOString())} · ${stamp.ms} ms from the tablet · pauses after 10 min without activity`
          ) : (
            'Pulled from the tablet over the LAN while this tab is open.'
          )}
        </div>
      </div>

      {isAdmin && (
        <div className="card card-body stack">
          <h2 style={{ margin: 0 }}>Remote</h2>
          <p className="faint small" style={{ margin: 0 }}>
            {d.has_agent
              ? 'Click the picture to tap anywhere, drag to swipe, right-click for a long press. KioskHub Agent does the taps.'
              : "Click the picture to tap, drag or use the wheel to scroll. Taps work inside the kiosk web page; for the app's own screens and Android dialogs, use the keys below, or pair KioskHub Agent (device Settings)."}
          </p>
          <div className="dpad">
            {PAD.map(([k, l], i) =>
              k ? (
                <button key={i} className="btn" onClick={() => void send({ key: k })} aria-label={k}>
                  {l}
                </button>
              ) : (
                <span key={i} />
              ),
            )}
          </div>
          <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
            <button className="btn sm" onClick={() => void send({ key: 'back' })}>
              Back
            </button>
            <button className="btn sm" onClick={() => void send({ key: 'home' })}>
              Home
            </button>
            <button className="btn sm" onClick={() => void send({ key: 'menu' })}>
              Menu
            </button>
          </div>
          <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
            {(
              [
                ['enter', 'Enter'],
                ['backspace', '⌫'],
                ['tab', 'Tab'],
                ['escape', 'Esc'],
                ['volumedown', 'Vol −'],
                ['volumeup', 'Vol +'],
              ] as const
            ).map(([k, l]) => (
              <button key={k} className="btn sm" onClick={() => void send({ keyboard: k })}>
                {l}
              </button>
            ))}
          </div>
          {d.has_agent && (
            <div className="row" style={{ gap: 6, justifyContent: 'center' }}>
              {(
                [
                  ['recents', 'Recent apps'],
                  ['notifications', 'Notifications'],
                  ['quick_settings', 'Quick settings'],
                ] as const
              ).map(([g, l]) => (
                <button key={g} className="btn sm" onClick={() => void send({ global: g })}>
                  {l}
                </button>
              ))}
            </div>
          )}
          <form
            className="row"
            style={{ gap: 6 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!text) return;
              void send({ text }).then(() => setText(''));
            }}
          >
            <input
              style={{ flex: 1, minWidth: 120 }}
              placeholder="Type into the focused field"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={500}
            />
            <button className="btn primary">Type</button>
          </form>
          <label className="row small" style={{ gap: 6 }}>
            <input type="checkbox" checked={kbd} onChange={(e) => setKbd(e.target.checked)} />
            Use my keyboard: click the screen, then arrows, Enter = OK, Esc = back, letters type
          </label>
        </div>
      )}
    </div>
  );
}
