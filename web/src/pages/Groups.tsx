import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Device, type Group, type Profile } from '../api';
import { PageHead, useAuth } from '../App';
import { useApi } from '../hooks';
import { Empty, ErrorBox, Icon, Loading, Modal, OnlineBadge, useUi } from '../components/ui';
import { CommandPanel } from '../components/CommandPanel';
import { EnrollDialog } from './Devices';

export function GroupsPage() {
  const { isAdmin } = useAuth();
  const { toast, confirm } = useUi();
  const groups = useApi<Group[]>('/api/groups', {
    live: (e) => e.type === 'device' || e.type === 'device_removed',
  });
  const devices = useApi<Device[]>('/api/devices', { live: (e) => e.type === 'device' });
  const [edit, setEdit] = useState<Partial<Group> | null>(null);
  const [cmd, setCmd] = useState<Group | null>(null);
  const [enroll, setEnroll] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const del = async (g: Group) => {
    if (
      !(await confirm(
        'Delete group',
        `Delete "${g.name}"? Its ${g.device_count} device(s) stay enrolled, without a group.`,
        { danger: true, confirm: 'Delete' },
      ))
    )
      return;
    try {
      await api.del(`/api/groups/${g.id}`);
      groups.reload();
    } catch (e: any) {
      toast(e.message, true);
    }
  };

  return (
    <>
      <PageHead
        title="Groups"
        sub="Organise devices, give them a shared profile, and act on all of them at once."
      >
        {isAdmin && (
          <button
            className="btn primary"
            onClick={() => setEdit({ name: '', description: '', profile_id: null })}
          >
            <Icon name="plus" /> New group
          </button>
        )}
      </PageHead>
      <ErrorBox error={groups.error} />
      {!groups.data ? (
        <Loading />
      ) : groups.data.length === 0 ? (
        <div className="card">
          <Empty title="No groups yet">
            Groups let you push one profile and one command to many tablets.
          </Empty>
        </div>
      ) : (
        <div className="stack">
          {groups.data.map((g) => {
            const members = (devices.data ?? []).filter((d) => d.group_id === g.id);
            return (
              <div key={g.id} className="card">
                <div className="card-head" style={{ flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0 }}>
                    <h2>{g.name}</h2>
                    <div className="muted small">
                      {g.online_count}/{g.device_count} online · profile: {g.profile_name ?? 'none'}
                      {g.description && ` · ${g.description}`}
                    </div>
                  </div>
                  <div className="spacer" />
                  <button className="btn sm" onClick={() => setOpen(open === g.id ? null : g.id)}>
                    {open === g.id ? 'Hide devices' : 'Show devices'}
                  </button>
                  {isAdmin && (
                    <>
                      <button className="btn sm primary" onClick={() => setCmd(g)} disabled={!g.device_count}>
                        Send command…
                      </button>
                      <button className="btn sm" onClick={() => setEnroll(g.id)}>
                        Enroll into group
                      </button>
                      <button className="btn sm icon" onClick={() => setEdit(g)} aria-label="Edit">
                        <Icon name="edit" size={15} />
                      </button>
                      <button className="btn sm icon danger" onClick={() => void del(g)} aria-label="Delete">
                        <Icon name="trash" size={15} />
                      </button>
                    </>
                  )}
                </div>
                {open === g.id && (
                  <div className="table-wrap">
                    {members.length === 0 ? (
                      <div className="empty small">
                        No device in this group. Move devices here from the device list (select, then "Move to
                        group").
                      </div>
                    ) : (
                      <table>
                        <tbody>
                          {members.map((d) => (
                            <tr key={d.id}>
                              <td>
                                <Link to={`/devices/${d.id}`}>{d.name}</Link>
                              </td>
                              <td>
                                <OnlineBadge online={d.online} />
                              </td>
                              <td className="muted small ellipsis" style={{ maxWidth: 300 }}>
                                {d.telemetry.app?.current_url}
                              </td>
                              {isAdmin && (
                                <td className="right">
                                  <button
                                    className="btn sm ghost"
                                    onClick={() =>
                                      void api
                                        .post(`/api/groups/${g.id}/members`, {
                                          device_ids: [d.id],
                                          remove: true,
                                        })
                                        .then(() => (groups.reload(), devices.reload()))
                                    }
                                  >
                                    Remove
                                  </button>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {edit && (
        <GroupEditor
          g={edit}
          onClose={() => setEdit(null)}
          onSaved={() => (setEdit(null), groups.reload())}
        />
      )}
      {cmd && (
        <Modal title={`Command for group "${cmd.name}"`} onClose={() => setCmd(null)} wide>
          <CommandPanel
            target={{ group_id: cmd.id, label: `all ${cmd.device_count} devices of "${cmd.name}"` }}
            onSent={() => setCmd(null)}
          />
        </Modal>
      )}
      {enroll !== null && <EnrollDialog groupId={enroll} onClose={() => setEnroll(null)} />}
    </>
  );
}

function GroupEditor({
  g,
  onClose,
  onSaved,
}: {
  g: Partial<Group>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const profiles = useApi<Profile[]>('/api/profiles');
  const { toast } = useUi();
  const [name, setName] = useState(g.name ?? '');
  const [description, setDescription] = useState(g.description ?? '');
  const [profileId, setProfileId] = useState(g.profile_id ? String(g.profile_id) : '');
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { name, description, profile_id: profileId ? Number(profileId) : null };
    try {
      if (g.id) {
        const r = await api.put<{ pushed: number }>(`/api/groups/${g.id}`, body);
        if (r.pushed) toast(`Profile pushed to ${r.pushed} device(s)`);
      } else await api.post('/api/groups', body);
      onSaved();
    } catch (err: any) {
      setError(err.message);
    }
  };
  return (
    <Modal
      title={g.id ? 'Edit group' : 'New group'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" form="group-form">
            Save
          </button>
        </>
      }
    >
      <form id="group-form" className="stack" onSubmit={save}>
        <ErrorBox error={error} />
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </label>
        <label className="field">
          Description
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="field">
          Profile <span className="hint">pushed to every device of the group</span>
          <select value={profileId} onChange={(e) => setProfileId(e.target.value)}>
            <option value="">None</option>
            {(profiles.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </form>
    </Modal>
  );
}
