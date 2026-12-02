import { useEffect, useState } from 'react';
import { api } from '../api';
import { PageHead, useAuth } from '../App';
import { ago, dateTime, until } from '../format';
import { useApi } from '../hooks';
import { Empty, ErrorBox, Icon, Loading, Modal, useUi } from '../components/ui';
import { TargetPicker, type TargetValue } from '../components/TargetPicker';
import { COMMANDS, COMMAND_BY_TYPE } from '../../../src/shared/commands';

interface Schedule {
  id: number;
  name: string;
  cron: string;
  timezone: string;
  target_type: TargetValue['type'];
  target_id: string | null;
  target_name: string | null;
  action: string;
  params: Record<string, any>;
  enabled: boolean;
  last_run_at: string | null;
  last_result: string | null;
  next_run: string | null;
}

const SCHEDULABLE = COMMANDS.filter((c) => !c.secretParams?.length && c.channel !== 'update');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Describe simple "m h * * dow" expressions in words. */
function describe(cron: string): string {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-6](?:[,-][0-6])*)$/.exec(cron.trim());
  if (!m) return cron;
  const time = `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}`;
  if (m[3] === '*') return `Every day at ${time}`;
  if (m[3] === '1-5') return `Weekdays at ${time}`;
  if (m[3] === '0,6' || m[3] === '6,0') return `Weekends at ${time}`;
  return `${m[3]
    .split(',')
    .map((d) =>
      d.includes('-')
        ? d
            .split('-')
            .map((x) => DAYS[+x])
            .join('–')
        : DAYS[+d],
    )
    .join(', ')} at ${time}`;
}

export function SchedulesPage() {
  const { isAdmin } = useAuth();
  const { toast, confirm } = useUi();
  const list = useApi<Schedule[]>('/api/schedules', { pollMs: 60000 });
  const [edit, setEdit] = useState<Partial<Schedule> | null>(null);

  const run = async (s: Schedule) => {
    try {
      const r = await api.post<{ result: string }>(`/api/schedules/${s.id}/run`);
      toast(`${s.name}: ${r.result}`);
      list.reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  };
  const toggle = async (s: Schedule) => {
    await api
      .put(`/api/schedules/${s.id}`, { ...s, enabled: !s.enabled })
      .catch((e) => toast(e.message, true));
    list.reload();
  };
  const del = async (s: Schedule) => {
    if (!(await confirm('Delete schedule', `Delete "${s.name}"?`, { danger: true, confirm: 'Delete' })))
      return;
    await api.del(`/api/schedules/${s.id}`);
    list.reload();
  };

  return (
    <>
      <PageHead title="Schedules" sub="Timed actions, e.g. screen off at 23:00 and on at 07:00.">
        {isAdmin && (
          <button className="btn primary" onClick={() => setEdit({})}>
            <Icon name="plus" /> New schedule
          </button>
        )}
      </PageHead>
      <ErrorBox error={list.error} />
      {!list.data ? (
        <Loading />
      ) : list.data.length === 0 ? (
        <div className="card">
          <Empty title="No schedules">
            Turn screens off at night, reload pages every morning, change the URL for opening hours…
          </Empty>
        </div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>When</th>
                <th>Action</th>
                <th>Target</th>
                <th>Next / last run</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.id} style={{ opacity: s.enabled ? 1 : 0.55 }}>
                  <td>
                    <b>{s.name}</b>
                    {!s.enabled && (
                      <span className="badge" style={{ marginLeft: 6 }}>
                        Paused
                      </span>
                    )}
                  </td>
                  <td>
                    {describe(s.cron)}
                    <div className="faint small">
                      <span className="mono">{s.cron}</span> · {s.timezone}
                    </div>
                  </td>
                  <td>
                    {COMMAND_BY_TYPE[s.action]?.label ?? s.action}
                    {Object.keys(s.params).length > 0 && (
                      <div className="faint small">{Object.values(s.params).join(', ')}</div>
                    )}
                  </td>
                  <td>{s.target_name ?? '(deleted)'}</td>
                  <td className="small">
                    {s.enabled && s.next_run ? (
                      <span title={dateTime(s.next_run)}>next {until(s.next_run)}</span>
                    ) : (
                      '—'
                    )}
                    <div className="faint">
                      {s.last_run_at ? `last ${ago(s.last_run_at)}: ${s.last_result}` : 'never ran'}
                    </div>
                  </td>
                  <td className="right nowrap">
                    {isAdmin && (
                      <>
                        <button className="btn sm" onClick={() => void run(s)} title="Run now">
                          <Icon name="play" size={14} />
                        </button>{' '}
                        <button className="btn sm" onClick={() => void toggle(s)}>
                          {s.enabled ? 'Pause' : 'Resume'}
                        </button>{' '}
                        <button className="btn sm icon" onClick={() => setEdit(s)} aria-label="Edit">
                          <Icon name="edit" size={15} />
                        </button>{' '}
                        <button
                          className="btn sm icon danger"
                          onClick={() => void del(s)}
                          aria-label="Delete"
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
        <ScheduleEditor
          s={edit}
          onClose={() => setEdit(null)}
          onSaved={() => (setEdit(null), list.reload())}
        />
      )}
    </>
  );
}

function ScheduleEditor({
  s,
  onClose,
  onSaved,
}: {
  s: Partial<Schedule>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const [name, setName] = useState(s.name ?? '');
  const [mode, setMode] = useState<'simple' | 'cron'>(
    s.cron && describe(s.cron) === s.cron ? 'cron' : 'simple',
  );
  const parsed = /^(\d{1,2}) (\d{1,2}) \* \* (.+)$/.exec(s.cron ?? '');
  const [time, setTime] = useState(
    parsed ? `${parsed[2].padStart(2, '0')}:${parsed[1].padStart(2, '0')}` : '23:00',
  );
  const [days, setDays] = useState<string>(parsed ? parsed[3] : '*');
  const [cron, setCron] = useState(s.cron ?? '0 23 * * *');
  const [tz, setTz] = useState(s.timezone ?? browserTz);
  const [target, setTarget] = useState<TargetValue>({ type: s.target_type ?? 'all', id: s.target_id ?? '' });
  const [action, setAction] = useState(s.action ?? 'screen_off');
  const [params, setParams] = useState<Record<string, any>>(s.params ?? {});
  const [preview, setPreview] = useState<{ valid: boolean; next?: string[]; error?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const effective =
    mode === 'simple' ? `${Number(time.split(':')[1])} ${Number(time.split(':')[0])} * * ${days}` : cron;
  useEffect(() => {
    const t = setTimeout(
      () => void api.post('/api/schedules/preview', { cron: effective, timezone: tz }).then(setPreview),
      300,
    );
    return () => clearTimeout(t);
  }, [effective, tz]);

  const def = COMMAND_BY_TYPE[action];
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      name,
      cron: effective,
      timezone: tz,
      target_type: target.type,
      target_id: target.type === 'all' ? null : target.id,
      action,
      params: Object.fromEntries(
        (def.params ?? [])
          .filter((p) => params[p.name] !== undefined && params[p.name] !== '')
          .map((p) => [p.name, p.kind === 'number' ? Number(params[p.name]) : params[p.name]]),
      ),
      enabled: s.enabled ?? true,
    };
    try {
      if (s.id) await api.put(`/api/schedules/${s.id}`, body);
      else await api.post('/api/schedules', body);
      onSaved();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <Modal
      title={s.id ? 'Edit schedule' : 'New schedule'}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" form="sched-form" disabled={preview?.valid === false}>
            Save
          </button>
        </>
      }
    >
      <form id="sched-form" className="stack" onSubmit={save}>
        <ErrorBox error={error} />
        <label className="field">
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Screens off at night"
            required
            autoFocus
          />
        </label>
        <div className="row">
          <button
            type="button"
            className={`btn sm ${mode === 'simple' ? 'primary' : ''}`}
            onClick={() => setMode('simple')}
          >
            Simple
          </button>
          <button
            type="button"
            className={`btn sm ${mode === 'cron' ? 'primary' : ''}`}
            onClick={() => setMode('cron')}
          >
            Cron expression
          </button>
        </div>
        <div className="form-grid">
          {mode === 'simple' ? (
            <>
              <label className="field">
                Time
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
              </label>
              <label className="field">
                Days
                <select value={days} onChange={(e) => setDays(e.target.value)}>
                  <option value="*">Every day</option>
                  <option value="1-5">Weekdays (Mon–Fri)</option>
                  <option value="0,6">Weekends</option>
                  {DAYS.map((d, i) => (
                    <option key={d} value={String(i)}>
                      {d} only
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <label className="field">
              Cron <span className="hint">minute hour day month weekday</span>
              <input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} required />
            </label>
          )}
          <label className="field">
            Time zone
            <input value={tz} onChange={(e) => setTz(e.target.value)} list="tz-list" required />
            <datalist id="tz-list">
              {[
                browserTz,
                'UTC',
                'Europe/London',
                'Europe/Paris',
                'Europe/Berlin',
                'America/New_York',
                'America/Chicago',
                'America/Los_Angeles',
                'Asia/Tokyo',
                'Australia/Sydney',
              ].map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </label>
        </div>
        {preview &&
          (preview.valid ? (
            <div className="muted small">
              Next runs:{' '}
              {preview.next
                ?.slice(0, 3)
                .map((n) => dateTime(n))
                .join(' · ')}
            </div>
          ) : (
            <ErrorBox error={`Invalid schedule: ${preview.error}`} />
          ))}
        <TargetPicker value={target} onChange={setTarget} />
        <div className="form-grid">
          <label className="field">
            Action
            <select value={action} onChange={(e) => (setAction(e.target.value), setParams({}))}>
              {SCHEDULABLE.map((c) => (
                <option key={c.type} value={c.type}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {(def?.params ?? []).map((p) => (
            <label key={p.name} className="field">
              {p.label}
              {p.kind === 'textarea' ? (
                <textarea
                  value={params[p.name] ?? ''}
                  required={p.required}
                  onChange={(e) => setParams({ ...params, [p.name]: e.target.value })}
                />
              ) : (
                <input
                  type={p.kind === 'number' ? 'number' : 'text'}
                  min={p.min}
                  max={p.max}
                  value={params[p.name] ?? ''}
                  required={p.required}
                  placeholder={p.placeholder}
                  onChange={(e) => setParams({ ...params, [p.name]: e.target.value })}
                />
              )}
            </label>
          ))}
        </div>
      </form>
    </Modal>
  );
}
