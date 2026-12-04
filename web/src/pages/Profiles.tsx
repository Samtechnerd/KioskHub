import { useState } from 'react';
import { api, type Profile } from '../api';
import { PageHead, useAuth } from '../App';
import { ago } from '../format';
import { useApi } from '../hooks';
import { Empty, ErrorBox, Icon, Loading, Modal, useUi } from '../components/ui';

type Json = Record<string, any>;

const getPath = (o: Json, p: string) =>
  p.split('.').reduce<any>((c, k) => (c && typeof c === 'object' ? c[k] : undefined), o);
function setPath(o: Json, p: string, v: unknown): Json {
  const copy = structuredClone(o);
  const keys = p.split('.');
  let c = copy;
  for (const k of keys.slice(0, -1)) {
    if (typeof c[k] !== 'object' || c[k] === null) c[k] = {};
    c = c[k];
  }
  c[keys[keys.length - 1]] = v;
  return copy;
}
function unsetPath(o: Json, p: string): Json {
  const copy = structuredClone(o);
  const keys = p.split('.');
  const stack: Json[] = [copy];
  let c = copy;
  for (const k of keys.slice(0, -1)) {
    if (typeof c[k] !== 'object' || c[k] === null) return copy;
    c = c[k];
    stack.push(c);
  }
  delete c[keys[keys.length - 1]];
  // Drop objects left empty.
  for (let i = keys.length - 2; i >= 0; i--) {
    if (Object.keys(stack[i + 1]).length === 0) delete stack[i][keys[i]];
  }
  return copy;
}

interface Field {
  path: string;
  label: string;
  kind: 'text' | 'bool' | 'percent' | 'select' | 'number';
  options?: [string, string][];
  def: unknown;
  hint?: string;
}

/** Settings of the FreeKiosk app config that the form edits directly. Everything else: JSON. */
const FIELDS: Field[] = [
  { path: 'general.url', label: 'Start URL', kind: 'text', def: 'https://' },
  { path: 'general.autoReload', label: 'Auto reload on error', kind: 'bool', def: true },
  { path: 'display.defaultBrightness', label: 'Brightness', kind: 'percent', def: 0.7 },
  {
    path: 'display.screenOrientation',
    label: 'Screen orientation',
    kind: 'select',
    def: 'auto',
    options: [
      ['auto', 'Follow the device'],
      ['portrait', 'Portrait'],
      ['landscape', 'Landscape'],
      ['reverse_portrait', 'Portrait (upside down)'],
      ['reverse_landscape', 'Landscape (reversed)'],
    ],
  },
  { path: 'display.statusBar.enabled', label: 'Show status bar', kind: 'bool', def: false },
  {
    path: 'display.pullToRefresh',
    label: 'Pull down to refresh',
    kind: 'bool',
    def: true,
    hint: 'swipe down from the top to reload; FreeKiosk 2.1.0 or later',
  },
  {
    path: 'general.pausePageWhenScreenOff',
    label: 'Pause the page while the screen is off',
    kind: 'bool',
    def: true,
    hint: 'stops the page running with the screen off; FreeKiosk 2.1.0 or later',
  },
  { path: 'security.kioskEnabled', label: 'Kiosk lock (lock task)', kind: 'bool', def: true },
  {
    path: 'advanced.restApi.enabled',
    label: 'Local REST API',
    kind: 'bool',
    def: true,
    hint: 'needed for the LAN bridge (volume, open settings)',
  },
  { path: 'advanced.restApi.port', label: 'REST API port', kind: 'number', def: 8080 },
];

export function ProfilesPage() {
  const { isAdmin } = useAuth();
  const { toast, confirm } = useUi();
  const profiles = useApi<Profile[]>('/api/profiles');
  const [edit, setEdit] = useState<Partial<Profile> | null>(null);

  const del = async (p: Profile) => {
    if (
      !(await confirm('Delete profile', `Delete "${p.name}"? Devices keep their current settings.`, {
        danger: true,
        confirm: 'Delete',
      }))
    )
      return;
    await api.del(`/api/profiles/${p.id}`).catch((e) => toast(e.message, true));
    profiles.reload();
  };

  return (
    <>
      <PageHead
        title="Configuration profiles"
        sub="A set of app settings, pushed to every device or group it is assigned to."
      >
        {isAdmin && (
          <button className="btn primary" onClick={() => setEdit({ name: '', description: '', config: {} })}>
            <Icon name="plus" /> New profile
          </button>
        )}
      </PageHead>
      <ErrorBox error={profiles.error} />
      {!profiles.data ? (
        <Loading />
      ) : profiles.data.length === 0 ? (
        <div className="card">
          <Empty title="No profiles yet">
            Create one here, or start from a configured tablet: open it, then Configuration → "Create profile
            from this device".
          </Empty>
        </div>
      ) : (
        <div className="grid three">
          {profiles.data.map((p) => (
            <div key={p.id} className="card card-body stack" style={{ gap: 8 }}>
              <div className="row">
                <h2 style={{ margin: 0, flex: 1 }}>{p.name}</h2>
                {p.has_pin && <span className="badge">PIN</span>}
              </div>
              {p.description && <div className="muted small">{p.description}</div>}
              <div className="small">
                {Object.keys(p.config).length ? (
                  <span>
                    {countLeaves(p.config)} setting(s): <span className="muted">{summary(p.config)}</span>
                  </span>
                ) : (
                  <span className="muted">Empty profile</span>
                )}
              </div>
              <div className="muted small">
                Used by {p.device_count} device(s) · {p.group_count} group(s) · updated {ago(p.updated_at)}
              </div>
              <div className="row">
                <button className="btn sm" onClick={() => setEdit(p)}>
                  {isAdmin ? 'Edit' : 'View'}
                </button>
                {isAdmin && (
                  <button className="btn sm danger" onClick={() => void del(p)}>
                    Delete
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {edit && (
        <ProfileEditor
          p={edit}
          readOnly={!isAdmin}
          onClose={() => setEdit(null)}
          onSaved={() => (setEdit(null), profiles.reload())}
        />
      )}
    </>
  );
}

function countLeaves(o: unknown): number {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 1;
  return Object.values(o).reduce<number>((n, v) => n + countLeaves(v), 0);
}
function summary(c: Json): string {
  const parts: string[] = [];
  const url = getPath(c, 'general.url');
  if (url) parts.push(url);
  const b = getPath(c, 'display.defaultBrightness');
  if (typeof b === 'number') parts.push(`brightness ${Math.round(b * 100)}%`);
  const k = getPath(c, 'security.kioskEnabled');
  if (typeof k === 'boolean') parts.push(k ? 'locked' : 'unlocked');
  return parts.join(', ') || Object.keys(c).join(', ');
}

function ProfileEditor({
  p,
  readOnly,
  onClose,
  onSaved,
}: {
  p: Partial<Profile>;
  readOnly: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useUi();
  const [name, setName] = useState(p.name ?? '');
  const [description, setDescription] = useState(p.description ?? '');
  const [config, setConfig] = useState<Json>(p.config ?? {});
  const [json, setJson] = useState(() => JSON.stringify(p.config ?? {}, null, 2));
  const [jsonErr, setJsonErr] = useState<string | null>(null);
  const [pin, setPin] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const update = (c: Json) => {
    setConfig(c);
    setJson(JSON.stringify(c, null, 2));
    setJsonErr(null);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (jsonErr) return setError('Fix the JSON first');
    const body = { name, description, config, ...(pin !== undefined ? { pin } : {}) };
    try {
      if (p.id) {
        const r = await api.put<{ pushed: number }>(`/api/profiles/${p.id}`, body);
        toast(r.pushed ? `Saved and pushed to ${r.pushed} device(s)` : 'Saved');
      } else {
        await api.post('/api/profiles', body);
        toast('Profile created');
      }
      onSaved();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Modal
      title={p.id ? `Profile: ${p.name}` : 'New profile'}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {readOnly ? 'Close' : 'Cancel'}
          </button>
          {!readOnly && (
            <button className="btn primary" form="profile-form">
              {p.id ? 'Save and push' : 'Create'}
            </button>
          )}
        </>
      }
    >
      <form id="profile-form" className="stack" onSubmit={save}>
        <ErrorBox error={error} />
        <div className="form-grid">
          <label className="field">
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required disabled={readOnly} />
          </label>
          <label className="field">
            Description
            <input value={description} onChange={(e) => setDescription(e.target.value)} disabled={readOnly} />
          </label>
        </div>
        <div className="info-box small">
          Tick a setting to manage it. Unticked settings are left as they are on each tablet.
        </div>
        <div className="card">
          <table>
            <tbody>
              {FIELDS.map((f) => {
                const v = getPath(config, f.path);
                const managed = v !== undefined;
                return (
                  <tr key={f.path}>
                    <td style={{ width: 32 }}>
                      <input
                        type="checkbox"
                        checked={managed}
                        disabled={readOnly}
                        aria-label={`Manage ${f.label}`}
                        onChange={(e) =>
                          update(
                            e.target.checked ? setPath(config, f.path, f.def) : unsetPath(config, f.path),
                          )
                        }
                      />
                    </td>
                    <td>
                      <b>{f.label}</b>
                      {f.hint && <div className="faint small">{f.hint}</div>}
                      <div className="faint small mono">{f.path}</div>
                    </td>
                    <td style={{ width: '45%' }}>
                      {managed && (
                        <FieldInput
                          f={f}
                          v={v}
                          disabled={readOnly}
                          onChange={(nv) => update(setPath(config, f.path, nv))}
                        />
                      )}
                    </td>
                  </tr>
                );
              })}
              <tr>
                <td />
                <td>
                  <b>Settings PIN</b>
                  <div className="faint small">
                    4–6 digits, stored encrypted, never shown again. Empty = keep as is.
                  </div>
                </td>
                <td>
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="\d{4,6}"
                    placeholder={p.has_pin ? 'set (unchanged)' : 'not managed'}
                    value={pin ?? ''}
                    disabled={readOnly}
                    autoComplete="new-password"
                    onChange={(e) => setPin(e.target.value || undefined)}
                  />
                  {p.has_pin && !readOnly && (
                    <label className="check small" style={{ marginTop: 6 }}>
                      <input
                        type="checkbox"
                        checked={pin === ''}
                        onChange={(e) => setPin(e.target.checked ? '' : undefined)}
                      />
                      Stop managing the PIN
                    </label>
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <label className="field">
          All settings (JSON, in the app's config format)
          <span className="hint">
            Sections: general, display, security, advanced. Tip: create a profile from a configured device to
            see every key.
          </span>
          <textarea
            className="code"
            value={json}
            readOnly={readOnly}
            spellCheck={false}
            onChange={(e) => {
              setJson(e.target.value);
              try {
                const parsed = JSON.parse(e.target.value || '{}');
                if (typeof parsed !== 'object' || Array.isArray(parsed) || parsed === null)
                  throw new Error('must be an object');
                setConfig(parsed);
                setJsonErr(null);
              } catch (err: any) {
                setJsonErr(err.message);
              }
            }}
          />
        </label>
        <ErrorBox error={jsonErr && `JSON: ${jsonErr}`} />
      </form>
    </Modal>
  );
}

function FieldInput({
  f,
  v,
  onChange,
  disabled,
}: {
  f: Field;
  v: any;
  onChange: (v: unknown) => void;
  disabled: boolean;
}) {
  switch (f.kind) {
    case 'bool':
      return (
        <select value={v ? '1' : '0'} onChange={(e) => onChange(e.target.value === '1')} disabled={disabled}>
          <option value="1">On</option>
          <option value="0">Off</option>
        </select>
      );
    case 'percent':
      return (
        <div className="row">
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(Number(v) * 100)}
            onChange={(e) => onChange(Number(e.target.value) / 100)}
            style={{ flex: 1 }}
            disabled={disabled}
          />
          <b style={{ width: 40 }}>{Math.round(Number(v) * 100)}%</b>
        </div>
      );
    case 'select':
      return (
        <select value={String(v)} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
          {f.options!.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      );
    case 'number':
      return (
        <input
          type="number"
          value={Number(v)}
          onChange={(e) => onChange(Number(e.target.value))}
          disabled={disabled}
        />
      );
    default:
      return <input value={String(v ?? '')} onChange={(e) => onChange(e.target.value)} disabled={disabled} />;
  }
}
