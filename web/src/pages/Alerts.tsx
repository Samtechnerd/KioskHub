import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Group } from '../api';
import { PageHead, useAuth } from '../App';
import { ago, dateTime } from '../format';
import { useApi } from '../hooks';
import { Empty, ErrorBox, Icon, Loading, Modal, useUi } from '../components/ui';

interface Alert {
  id: number;
  rule_name: string | null;
  device_id: string | null;
  device_name: string | null;
  kind: string;
  message: string;
  state: 'firing' | 'resolved';
  started_at: string;
  resolved_at: string | null;
}
interface Rule {
  id: number;
  name: string;
  kind: string;
  threshold: number | null;
  group_id: number | null;
  group_name: string | null;
  channel_ids: number[];
  enabled: boolean;
}
interface Kind {
  kind: string;
  label: string;
  threshold?: string;
  def?: number;
}
interface Channel {
  id: number;
  name: string;
  type: 'email' | 'webhook' | 'ntfy';
  enabled: boolean;
  config: { to?: string; url?: string; has_secret?: boolean; has_token?: boolean };
}

export function AlertsPage() {
  const [tab, setTab] = useState<'alerts' | 'rules' | 'channels'>('alerts');
  return (
    <>
      <PageHead
        title="Alerts"
        sub="Get told when a device goes offline, runs low on battery, restarts or fails a command."
      />
      <div className="tabs">
        {(
          [
            ['alerts', 'Alerts'],
            ['rules', 'Rules'],
            ['channels', 'Notification channels'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'alerts' && <AlertList />}
      {tab === 'rules' && <Rules />}
      {tab === 'channels' && <Channels />}
    </>
  );
}

function AlertList() {
  const alerts = useApi<Alert[]>('/api/alerts?limit=300', { live: (e) => e.type === 'alert', pollMs: 60000 });
  if (!alerts.data) return <Loading />;
  const firing = alerts.data.filter((a) => a.state === 'firing');
  const past = alerts.data.filter((a) => a.state === 'resolved');
  const table = (rows: Alert[]) => (
    <div className="table-wrap">
      <table>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td style={{ width: 110 }}>
                {a.state === 'firing' ? (
                  <span className="badge critical">
                    <Icon name="alert" size={12} /> Active
                  </span>
                ) : (
                  <span className="badge">
                    <Icon name="check" size={12} />{' '}
                    {a.resolved_at && a.resolved_at !== a.started_at ? 'Resolved' : 'Event'}
                  </span>
                )}
              </td>
              <td>
                <b>{a.rule_name ?? a.kind}</b>
                <div className="small">{a.message}</div>
              </td>
              <td>{a.device_id ? <Link to={`/devices/${a.device_id}`}>{a.device_name}</Link> : '—'}</td>
              <td className="small nowrap" title={dateTime(a.started_at)}>
                {ago(a.started_at)}
                {a.state === 'firing' ? (
                  ''
                ) : a.resolved_at ? (
                  <div className="faint">ended {ago(a.resolved_at)}</div>
                ) : (
                  ''
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>Active ({firing.length})</h2>
        </div>
        {firing.length ? table(firing) : <div className="empty small">All clear.</div>}
      </div>
      <div className="card">
        <div className="card-head">
          <h2>History</h2>
        </div>
        {past.length ? (
          table(past)
        ) : (
          <div className="empty small">No alert yet. Create a rule to start monitoring.</div>
        )}
      </div>
    </div>
  );
}

function Rules() {
  const { isAdmin } = useAuth();
  const { confirm } = useUi();
  const rules = useApi<{ rules: Rule[]; kinds: Kind[] }>('/api/alert-rules');
  const channels = useApi<{ channels: Channel[] }>('/api/alert-channels');
  const [edit, setEdit] = useState<Partial<Rule> | null>(null);
  if (!rules.data) return <Loading />;
  const kindLabel = (k: string) => rules.data!.kinds.find((x) => x.kind === k);
  const chName = (id: number) => channels.data?.channels.find((c) => c.id === id)?.name ?? `#${id}`;
  return (
    <div className="stack">
      {isAdmin && (
        <div>
          <button
            className="btn primary"
            onClick={() => setEdit({ kind: 'offline', threshold: 5, enabled: true, channel_ids: [] })}
          >
            <Icon name="plus" /> New rule
          </button>
        </div>
      )}
      {rules.data.rules.length === 0 ? (
        <div className="card">
          <Empty title="No rules">Start with "Device offline for 5 minutes" and "Battery below 20%".</Empty>
        </div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Condition</th>
                <th>Devices</th>
                <th>Notify</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rules.data.rules.map((r) => {
                const k = kindLabel(r.kind);
                return (
                  <tr key={r.id} style={{ opacity: r.enabled ? 1 : 0.55 }}>
                    <td>
                      <b>{r.name}</b>
                      {!r.enabled && (
                        <span className="badge" style={{ marginLeft: 6 }}>
                          Off
                        </span>
                      )}
                    </td>
                    <td>
                      {k?.label}
                      {k?.threshold && r.threshold !== null && ` (${r.threshold} ${k.threshold})`}
                    </td>
                    <td>{r.group_name ?? 'All devices'}</td>
                    <td className="small">
                      {r.channel_ids.length ? (
                        r.channel_ids.map(chName).join(', ')
                      ) : (
                        <span className="faint">dashboard only</span>
                      )}
                    </td>
                    <td className="right nowrap">
                      {isAdmin && (
                        <>
                          <button className="btn sm icon" onClick={() => setEdit(r)} aria-label="Edit">
                            <Icon name="edit" size={15} />
                          </button>{' '}
                          <button
                            className="btn sm icon danger"
                            aria-label="Delete"
                            onClick={async () => {
                              if (
                                await confirm('Delete rule', `Delete "${r.name}"?`, {
                                  danger: true,
                                  confirm: 'Delete',
                                })
                              ) {
                                await api.del(`/api/alert-rules/${r.id}`);
                                rules.reload();
                              }
                            }}
                          >
                            <Icon name="trash" size={15} />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <RuleEditor
          r={edit}
          kinds={rules.data.kinds}
          channels={channels.data?.channels ?? []}
          onClose={() => setEdit(null)}
          onSaved={() => (setEdit(null), rules.reload())}
        />
      )}
    </div>
  );
}

function RuleEditor({
  r,
  kinds,
  channels,
  onClose,
  onSaved,
}: {
  r: Partial<Rule>;
  kinds: Kind[];
  channels: Channel[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const groups = useApi<Group[]>('/api/groups');
  const [kind, setKind] = useState(r.kind ?? 'offline');
  const k = kinds.find((x) => x.kind === kind);
  const [name, setName] = useState(r.name ?? k?.label ?? '');
  const [threshold, setThreshold] = useState<string>(
    r.threshold != null ? String(r.threshold) : String(k?.def ?? ''),
  );
  const [groupId, setGroupId] = useState(r.group_id ? String(r.group_id) : '');
  const [chs, setChs] = useState<number[]>(r.channel_ids ?? []);
  const [enabled, setEnabled] = useState(r.enabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      name,
      kind,
      threshold: k?.threshold && threshold !== '' ? Number(threshold) : null,
      group_id: groupId ? Number(groupId) : null,
      channel_ids: chs,
      enabled,
    };
    try {
      if (r.id) await api.put(`/api/alert-rules/${r.id}`, body);
      else await api.post('/api/alert-rules', body);
      onSaved();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Modal
      title={r.id ? 'Edit rule' : 'New alert rule'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" form="rule-form">
            Save
          </button>
        </>
      }
    >
      <form id="rule-form" className="stack" onSubmit={save}>
        <ErrorBox error={error} />
        <label className="field">
          When
          <select
            value={kind}
            onChange={(e) => {
              const nk = kinds.find((x) => x.kind === e.target.value);
              if (!r.id && (!name || kinds.some((x) => x.label === name))) setName(nk?.label ?? '');
              setKind(e.target.value);
              setThreshold(String(nk?.def ?? ''));
            }}
          >
            {kinds.map((x) => (
              <option key={x.kind} value={x.kind}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        {k?.threshold && (
          <label className="field">
            Threshold ({k.threshold})
            <input
              type="number"
              min={0}
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              required
            />
          </label>
        )}
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label className="field">
          Devices
          <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">All devices</option>
            {(groups.data ?? []).map((g) => (
              <option key={g.id} value={g.id}>
                Group: {g.name}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          Notify
          {channels.length === 0 ? (
            <span className="faint small">
              No channel yet: add one in "Notification channels". Alerts still show in the dashboard.
            </span>
          ) : (
            channels.map((c) => (
              <label key={c.id} className="check">
                <input
                  type="checkbox"
                  checked={chs.includes(c.id)}
                  onChange={(e) => setChs(e.target.checked ? [...chs, c.id] : chs.filter((x) => x !== c.id))}
                />
                {c.name} <span className="faint">({c.type})</span>
              </label>
            ))
          )}
        </div>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
        </label>
      </form>
    </Modal>
  );
}

function Channels() {
  const { isAdmin } = useAuth();
  const { toast, confirm } = useUi();
  const ch = useApi<{ channels: Channel[]; smtp_configured: boolean }>('/api/alert-channels');
  const [edit, setEdit] = useState<Partial<Channel> | null>(null);
  if (!ch.data) return <Loading />;
  const test = async (c: Channel) => {
    const r = await api.post<{ ok: boolean; error?: string }>(`/api/alert-channels/${c.id}/test`);
    if (r.ok) toast(`Test sent to ${c.name}`);
    else toast(`${c.name}: ${r.error}`, true);
  };
  return (
    <div className="stack">
      {!ch.data.smtp_configured && (
        <div className="info-box small">
          Email needs SMTP_HOST (and usually SMTP_USER / SMTP_PASSWORD) in the server environment.
        </div>
      )}
      {isAdmin && (
        <div>
          <button
            className="btn primary"
            onClick={() => setEdit({ type: 'ntfy', enabled: true, config: {} })}
          >
            <Icon name="plus" /> New channel
          </button>
        </div>
      )}
      {ch.data.channels.length === 0 ? (
        <div className="card">
          <Empty title="No channel">
            Email (SMTP), a webhook (JSON POST, optional HMAC signature), or ntfy push notifications.
          </Empty>
        </div>
      ) : (
        <div className="card table-wrap">
          <table>
            <tbody>
              {ch.data.channels.map((c) => (
                <tr key={c.id} style={{ opacity: c.enabled ? 1 : 0.55 }}>
                  <td>
                    <b>{c.name}</b>
                  </td>
                  <td>
                    <span className="badge">{c.type}</span>
                  </td>
                  <td className="small ellipsis" style={{ maxWidth: 320 }}>
                    {c.config.to ?? c.config.url}
                  </td>
                  <td className="right nowrap">
                    {isAdmin && (
                      <>
                        <button className="btn sm" onClick={() => void test(c)}>
                          Send test
                        </button>{' '}
                        <button className="btn sm icon" onClick={() => setEdit(c)} aria-label="Edit">
                          <Icon name="edit" size={15} />
                        </button>{' '}
                        <button
                          className="btn sm icon danger"
                          aria-label="Delete"
                          onClick={async () => {
                            if (
                              await confirm('Delete channel', `Delete "${c.name}"?`, {
                                danger: true,
                                confirm: 'Delete',
                              })
                            ) {
                              await api.del(`/api/alert-channels/${c.id}`);
                              ch.reload();
                            }
                          }}
                        >
                          <Icon name="trash" size={15} />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <ChannelEditor c={edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), ch.reload())} />
      )}
    </div>
  );
}

function ChannelEditor({
  c,
  onClose,
  onSaved,
}: {
  c: Partial<Channel>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(c.name ?? '');
  const [type, setType] = useState<Channel['type']>(c.type ?? 'ntfy');
  const [to, setTo] = useState(c.config?.to ?? '');
  const [url, setUrl] = useState(c.config?.url ?? (c.id ? '' : 'https://ntfy.sh/'));
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [enabled, setEnabled] = useState(c.enabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const config: Record<string, string | undefined> = {
      to: type === 'email' ? to : undefined,
      url: type !== 'email' ? url : undefined,
    };
    if (type === 'webhook') config.secret = secret;
    if (type === 'ntfy') config.token = secret;
    try {
      if (c.id) await api.put(`/api/alert-channels/${c.id}`, { name, type, enabled, config });
      else await api.post('/api/alert-channels', { name, type, enabled, config });
      onSaved();
    } catch (err: any) {
      setError(err.message);
    }
  };
  const hasSecret = type === 'webhook' ? c.config?.has_secret : c.config?.has_token;

  return (
    <Modal
      title={c.id ? 'Edit channel' : 'New notification channel'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" form="ch-form">
            Save
          </button>
        </>
      }
    >
      <form id="ch-form" className="stack" onSubmit={save}>
        <ErrorBox error={error} />
        <div className="form-grid">
          <label className="field">
            Type
            <select value={type} onChange={(e) => setType(e.target.value as Channel['type'])}>
              <option value="ntfy">ntfy push</option>
              <option value="email">Email (SMTP)</option>
              <option value="webhook">Webhook</option>
            </select>
          </label>
          <label className="field">
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              placeholder="On-call phone"
            />
          </label>
        </div>
        {type === 'email' ? (
          <label className="field">
            Recipients <span className="hint">comma-separated</span>
            <input value={to} onChange={(e) => setTo(e.target.value)} required />
          </label>
        ) : (
          <label className="field">
            {type === 'ntfy' ? 'Topic URL' : 'URL'}
            <span className="hint">
              {type === 'ntfy'
                ? 'e.g. https://ntfy.sh/my-kiosks-abc123 or your own ntfy server'
                : 'receives a JSON POST per alert'}
            </span>
            <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required />
          </label>
        )}
        {type !== 'email' && (
          <label className="field">
            {type === 'ntfy' ? 'Access token' : 'Signing secret'}
            <span className="hint">
              {type === 'ntfy'
                ? 'optional, for protected topics'
                : 'optional; adds X-KioskHub-Signature: sha256=HMAC(body)'}
              {hasSecret && ' — one is set; leave empty to keep it'}
            </span>
            <input
              type="password"
              autoComplete="off"
              value={secret ?? ''}
              onChange={(e) => setSecret(e.target.value || undefined)}
            />
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
        </label>
      </form>
    </Modal>
  );
}
