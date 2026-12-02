import { useState } from 'react';
import { api } from '../api';
import { PageHead, useAuth } from '../App';
import { ago } from '../format';
import { useApi } from '../hooks';
import { ErrorBox, Icon, Loading, Modal, useUi } from '../components/ui';

interface Info {
  name: string;
  version: string;
  public_url: string;
  https: boolean;
  org_name: string;
  smtp_configured: boolean;
  mqtt: { enabled: boolean; connected?: boolean; url?: string; error?: string | null };
  offline_after_seconds: number;
  devices: number;
  online: number;
}

export function SettingsPage() {
  const info = useApi<Info>('/api/info', { pollMs: 30000 });
  return (
    <>
      <PageHead title="Settings & API" />
      {!info.data ? (
        <Loading />
      ) : (
        <div className="grid two" style={{ alignItems: 'start' }}>
          <div className="stack">
            <ServerInfo i={info.data} />
            <HomeAssistant i={info.data} />
          </div>
          <div className="stack">
            <Tokens />
            <Password />
          </div>
        </div>
      )}
    </>
  );
}

function ServerInfo({ i }: { i: Info }) {
  return (
    <div className="card card-body">
      <h2>Server</h2>
      <dl className="kv">
        <dt>Version</dt>
        <dd>
          {i.name} {i.version}
        </dd>
        <dt>Public URL</dt>
        <dd className="mono">
          {i.public_url}{' '}
          {i.https ? (
            <span className="badge good">https</span>
          ) : (
            <span className="badge warning">http — APK installs need https</span>
          )}
        </dd>
        <dt>Organisation</dt>
        <dd>{i.org_name}</dd>
        <dt>Devices</dt>
        <dd>
          {i.online} online of {i.devices}
        </dd>
        <dt>Offline after</dt>
        <dd>{i.offline_after_seconds} s without heartbeat</dd>
        <dt>Email (SMTP)</dt>
        <dd>
          {i.smtp_configured ? (
            <span className="badge good">configured</span>
          ) : (
            <span className="badge">not configured</span>
          )}
        </dd>
        <dt>MQTT</dt>
        <dd>
          {!i.mqtt.enabled ? (
            <span className="badge">off (set MQTT_URL)</span>
          ) : i.mqtt.connected ? (
            <span className="badge good">connected to {i.mqtt.url}</span>
          ) : (
            <span className="badge critical">not connected{i.mqtt.error ? `: ${i.mqtt.error}` : ''}</span>
          )}
        </dd>
      </dl>
      <p className="muted small" style={{ marginBottom: 0 }}>
        Server settings come from environment variables (see .env.example).
      </p>
    </div>
  );
}

function HomeAssistant({ i }: { i: Info }) {
  return (
    <div className="card card-body">
      <h2>Home Assistant</h2>
      <p className="small" style={{ marginTop: 0 }}>
        With <code>MQTT_URL</code> pointing at the broker Home Assistant uses, every device appears in Home
        Assistant automatically (MQTT discovery) with battery, Wi-Fi, storage, uptime, URL, online and
        charging sensors, a screen and kiosk-lock switch, brightness and volume sliders, a URL text field and
        buttons (reload, screenshot, wake, clear cache, reboot).
      </p>
      <p className="small">
        Status:{' '}
        {i.mqtt.enabled ? (i.mqtt.connected ? 'publishing' : 'waiting for the broker') : 'MQTT is off'}.
      </p>
      <h3>Topics</h3>
      <pre className="small">{`kioskhub/status                       online | offline
kioskhub/devices/<id>/state           JSON telemetry
kioskhub/devices/<id>/availability    online | offline
kioskhub/devices/<id>/cmd/<name>      reload, screen ON/OFF, brightness 0-100,
                                      volume 0-100, url <text>, kiosk ON/OFF ...
kioskhub/devices/<id>/command         {"type": "toast", "params": {"message": "Hi"}}`}</pre>
      <h3 style={{ marginTop: 12 }}>REST API</h3>
      <p className="small" style={{ margin: 0 }}>
        Everything the dashboard does is available at <code>{i.public_url}/api/…</code> with an API token (
        <code>Authorization: Bearer khp_…</code>
        ). See docs/API.md. Example:
      </p>
      <pre
        className="small"
        style={{ marginTop: 8, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
      >{`curl -H "Authorization: Bearer $TOKEN" ${i.public_url}/api/devices
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \\
  -d '{"type":"reload","all":true}' ${i.public_url}/api/commands`}</pre>
    </div>
  );
}

interface Token {
  id: number;
  name: string;
  prefix: string;
  role: string;
  created_at: string;
  last_used_at: string | null;
}

function Tokens() {
  const { isAdmin } = useAuth();
  const { toast, confirm } = useUi();
  const tokens = useApi<Token[]>('/api/tokens');
  const [name, setName] = useState('');
  const [role, setRole] = useState<'viewer' | 'admin'>('viewer');
  const [created, setCreated] = useState<string | null>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.post<{ token: string }>('/api/tokens', { name, role });
      setCreated(r.token);
      setName('');
      tokens.reload();
    } catch (err: any) {
      toast(err.message, true);
    }
  };

  return (
    <div className="card card-body stack">
      <h2 style={{ margin: 0 }}>API tokens</h2>
      <p className="muted small" style={{ margin: 0 }}>
        For scripts and Home Assistant REST integrations. A token acts as you, with at most the role you
        choose.
      </p>
      <form className="row" onSubmit={create}>
        <input
          style={{ flex: 1, minWidth: 160 }}
          placeholder="Token name, e.g. home-assistant"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
        <select
          style={{ width: 'auto' }}
          value={role}
          onChange={(e) => setRole(e.target.value as 'viewer' | 'admin')}
        >
          <option value="viewer">Read-only</option>
          {isAdmin && <option value="admin">Full control</option>}
        </select>
        <button className="btn primary">
          <Icon name="plus" /> Create
        </button>
      </form>
      {!tokens.data ? null : tokens.data.length === 0 ? (
        <div className="faint small">No token yet.</div>
      ) : (
        <table>
          <tbody>
            {tokens.data.map((t) => (
              <tr key={t.id}>
                <td>
                  <b>{t.name}</b>
                  <div className="faint small mono">{t.prefix}…</div>
                </td>
                <td>
                  <span className="badge">{t.role === 'admin' ? 'full control' : 'read-only'}</span>
                </td>
                <td className="small">used {ago(t.last_used_at)}</td>
                <td className="right">
                  <button
                    className="btn sm danger"
                    onClick={async () => {
                      if (
                        await confirm(
                          'Revoke token',
                          `Revoke "${t.name}"? Anything using it stops working.`,
                          { danger: true, confirm: 'Revoke' },
                        )
                      ) {
                        await api.del(`/api/tokens/${t.id}`);
                        tokens.reload();
                      }
                    }}
                  >
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {created && (
        <Modal
          title="Your new token"
          onClose={() => setCreated(null)}
          footer={
            <button className="btn primary" onClick={() => setCreated(null)}>
              I saved it
            </button>
          }
        >
          <div className="warn-box small">Copy it now: it is not shown again.</div>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', userSelect: 'all' }}>{created}</pre>
          <button
            className="btn"
            onClick={() => void navigator.clipboard?.writeText(created).then(() => toast('Copied'))}
          >
            Copy
          </button>
        </Modal>
      )}
    </div>
  );
}

function Password() {
  const { toast } = useUi();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.post('/api/me/password', { current, password });
      toast('Password changed');
      setCurrent('');
      setPassword('');
    } catch (err: any) {
      setError(err.message);
    }
  };
  return (
    <form className="card card-body stack" onSubmit={save}>
      <h2 style={{ margin: 0 }}>Change my password</h2>
      <ErrorBox error={error} />
      <label className="field">
        Current password
        <input
          type="password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      <label className="field">
        New password
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          minLength={8}
          required
        />
      </label>
      <div>
        <button className="btn primary">Change password</button>
      </div>
    </form>
  );
}
