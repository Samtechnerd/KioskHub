import { useState } from 'react';
import { api } from '../api';
import { COMMANDS, type CommandDef } from '../../../src/shared/commands';
import { useApi } from '../hooks';
import { Modal, useUi } from './ui';

export interface Target {
  device_ids?: string[];
  group_id?: number;
  all?: boolean;
  /** Human label used in confirmations, e.g. "Lobby tablet" or "3 devices". */
  label: string;
}

const CATEGORIES: CommandDef['category'][] = ['Content', 'Screen', 'Audio', 'System', 'Security'];

const NOTES: Partial<Record<CommandDef['channel'], string>> = {
  config: 'Applied with the next heartbeat (within ~30 s).',
  lan: "Runs over the LAN through the tablet's local REST API (must be on and reachable).",
  update: 'Needs FreeKiosk as Device Owner, and an https:// PUBLIC_URL for real tablets.',
};

export function CommandPanel({
  target,
  onSent,
  compact,
  exclude = [],
}: {
  target: Target;
  onSent?: () => void;
  compact?: boolean;
  exclude?: string[];
}) {
  const { toast, confirm } = useUi();
  const [form, setForm] = useState<CommandDef | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const send = async (def: CommandDef, params: Record<string, unknown> = {}) => {
    setBusy(def.type);
    try {
      const r = await api.post<{ commands: unknown[] }>('/api/commands', {
        type: def.type,
        params,
        device_ids: target.device_ids,
        group_id: target.group_id,
        all: target.all,
      });
      toast(`${def.label}: sent to ${r.commands.length} device${r.commands.length === 1 ? '' : 's'}`);
      onSent?.();
      return true;
    } catch (e: any) {
      toast(e.message, true);
      return false;
    } finally {
      setBusy(null);
    }
  };

  const click = async (def: CommandDef) => {
    if (def.params?.length) return setForm(def);
    if (
      def.confirm &&
      !(await confirm(def.label, `${def.label} on ${target.label}?`, { danger: true, confirm: def.label }))
    ) {
      return;
    }
    await send(def);
  };

  const list = COMMANDS.filter((c) => !exclude.includes(c.type));
  return (
    <div className="cmd-groups">
      {CATEGORIES.map((cat) => {
        const items = list.filter((c) => c.category === cat);
        if (!items.length) return null;
        return (
          <div key={cat} className="cmd-group">
            {!compact && <h3>{cat}</h3>}
            <div className="row">
              {items.map((c) => (
                <button
                  key={c.type}
                  className="btn sm"
                  disabled={busy !== null}
                  onClick={() => void click(c)}
                  title={NOTES[c.channel]}
                >
                  {busy === c.type ? '…' : c.label}
                  {c.params?.length ? '…' : ''}
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {form && (
        <ParamForm def={form} target={target} onClose={() => setForm(null)} onSend={(p) => send(form, p)} />
      )}
    </div>
  );
}

function ParamForm({
  def,
  target,
  onClose,
  onSend,
}: {
  def: CommandDef;
  target: Target;
  onClose: () => void;
  onSend: (params: Record<string, unknown>) => Promise<boolean>;
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (def.params ?? []).map((p) => [p.name, p.kind === 'number' ? String(p.max === 100 ? 70 : '') : '']),
    ),
  );
  const apks = useApi<any[]>(def.params?.some((p) => p.kind === 'apk') ? '/api/apks' : null);
  const [sending, setSending] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    const params: Record<string, unknown> = {};
    for (const p of def.params ?? []) {
      const v = values[p.name];
      if (v === '' || v === undefined) continue;
      params[p.name] = p.kind === 'number' || p.kind === 'apk' ? Number(v) : v;
    }
    const ok = await onSend(params);
    setSending(false);
    if (ok) onClose();
  };

  return (
    <Modal
      title={`${def.label} — ${target.label}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" form="cmd-form" disabled={sending}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </>
      }
    >
      <form id="cmd-form" className="stack" onSubmit={submit}>
        {def.params!.map((p) => (
          <label key={p.name} className="field">
            {p.label}
            {p.kind === 'textarea' ? (
              <textarea
                className="code"
                style={{ minHeight: 120 }}
                value={values[p.name]}
                required={p.required}
                onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}
              />
            ) : p.kind === 'number' && p.max !== undefined ? (
              <div className="row">
                <input
                  type="range"
                  min={p.min}
                  max={p.max}
                  value={values[p.name] || 0}
                  style={{ flex: 1 }}
                  onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}
                />
                <b style={{ width: 44, textAlign: 'right' }}>{values[p.name] || 0}%</b>
              </div>
            ) : p.kind === 'apk' ? (
              <select
                required
                value={values[p.name]}
                onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}
              >
                <option value="">Choose an uploaded APK…</option>
                {(apks.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.package_name || a.filename} {a.version_name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={p.kind === 'password' ? 'password' : p.kind === 'url' ? 'url' : 'text'}
                value={values[p.name]}
                required={p.required}
                placeholder={p.placeholder}
                autoComplete="off"
                onChange={(e) => setValues({ ...values, [p.name]: e.target.value })}
              />
            )}
          </label>
        ))}
        {NOTES[def.channel] && <div className="muted small">{NOTES[def.channel]}</div>}
      </form>
    </Modal>
  );
}
