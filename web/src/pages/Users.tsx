import { useState } from 'react';
import { api } from '../api';
import { PageHead, useAuth } from '../App';
import { ago } from '../format';
import { useApi } from '../hooks';
import { ErrorBox, Icon, Loading, Modal, useUi } from '../components/ui';

interface User {
  id: number;
  email: string;
  name: string;
  role: 'admin' | 'viewer';
  created_at: string;
  last_login_at: string | null;
}

export function UsersPage() {
  const { me } = useAuth();
  const { toast, confirm } = useUi();
  const users = useApi<User[]>('/api/users');
  const [edit, setEdit] = useState<Partial<User> | null>(null);
  return (
    <>
      <PageHead title="Users" sub="Admins manage everything; viewers can look but not change anything.">
        <button className="btn primary" onClick={() => setEdit({ role: 'viewer' })}>
          <Icon name="plus" /> Add user
        </button>
      </PageHead>
      <ErrorBox error={users.error} />
      {!users.data ? (
        <Loading />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Last sign-in</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.data.map((u) => (
                <tr key={u.id}>
                  <td>
                    <b>{u.name || u.email}</b>
                    {u.name && <div className="faint small">{u.email}</div>}
                  </td>
                  <td>
                    <span className={`badge ${u.role === 'admin' ? 'accent' : ''}`}>{u.role}</span>
                  </td>
                  <td className="small">{ago(u.last_login_at)}</td>
                  <td className="right nowrap">
                    <button className="btn sm icon" onClick={() => setEdit(u)} aria-label="Edit">
                      <Icon name="edit" size={15} />
                    </button>{' '}
                    {u.id !== me?.id && (
                      <button
                        className="btn sm icon danger"
                        aria-label="Delete"
                        onClick={async () => {
                          if (
                            !(await confirm('Delete user', `Delete ${u.email}?`, {
                              danger: true,
                              confirm: 'Delete',
                            }))
                          )
                            return;
                          await api.del(`/api/users/${u.id}`).catch((e) => toast(e.message, true));
                          users.reload();
                        }}
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <UserEditor u={edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), users.reload())} />
      )}
    </>
  );
}

function UserEditor({ u, onClose, onSaved }: { u: Partial<User>; onClose: () => void; onSaved: () => void }) {
  const [email, setEmail] = useState(u.email ?? '');
  const [name, setName] = useState(u.name ?? '');
  const [role, setRole] = useState(u.role ?? 'viewer');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { email, name, role, ...(password ? { password } : {}) };
    try {
      if (u.id) await api.put(`/api/users/${u.id}`, body);
      else await api.post('/api/users', body);
      onSaved();
    } catch (err: any) {
      setError(err.message);
    }
  };
  return (
    <Modal
      title={u.id ? 'Edit user' : 'Add user'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" form="user-form">
            Save
          </button>
        </>
      }
    >
      <form id="user-form" className="stack" onSubmit={save}>
        <ErrorBox error={error} />
        <label className="field">
          Email or user name
          <input value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Display name
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          Role
          <select value={role} onChange={(e) => setRole(e.target.value as User['role'])}>
            <option value="viewer">Viewer — read-only</option>
            <option value="admin">Admin — full control</option>
          </select>
        </label>
        <label className="field">
          {u.id ? 'New password' : 'Password'}{' '}
          <span className="hint">
            {u.id ? 'leave empty to keep; setting one signs the user out' : 'at least 8 characters'}
          </span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required={!u.id}
            minLength={8}
            autoComplete="new-password"
          />
        </label>
      </form>
    </Modal>
  );
}
