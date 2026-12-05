import { useRef, useState } from 'react';
import { api } from '../api';
import { PageHead, useAuth } from '../App';
import { ago, bytes, dateTime } from '../format';
import { useApi } from '../hooks';
import { CommandStatus, Empty, ErrorBox, Icon, Loading, Modal, useUi } from '../components/ui';
import { SendFileDialog } from '../components/SendFile';
import { TargetPicker, targetBody, type TargetValue } from '../components/TargetPicker';

interface Apk {
  id: number;
  filename: string;
  package_name: string;
  version_name: string;
  version_code: number | null;
  size: number;
  sha256: string;
  created_at: string;
  installed: number;
  in_progress: number;
  failed: number;
}

export function ApksPage() {
  const { isAdmin } = useAuth();
  const { toast, confirm } = useUi();
  const apks = useApi<Apk[]>('/api/apks', { live: (e) => e.type === 'command' });
  const info = useApi<{ https: boolean; public_url: string }>('/api/info');
  const [installFor, setInstallFor] = useState<Apk | null>(null);
  const [statusFor, setStatusFor] = useState<Apk | null>(null);
  const [sendingFile, setSendingFile] = useState(false);
  // Fraction of the file sent to KioskHub, or null when nothing is uploading.
  const [progress, setProgress] = useState<{ name: string; done: number } | null>(null);
  const uploading = progress !== null;
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    setProgress({ name: file.name, done: 0 });
    try {
      const r = await api.upload<Apk>('/api/apks', fd, (done) => setProgress({ name: file.name, done }));
      toast(`Uploaded ${r.package_name} ${r.version_name}`);
      apks.reload();
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setProgress(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const del = async (a: Apk) => {
    if (
      !(await confirm('Delete APK', `Delete ${a.filename}? Installed apps are not affected.`, {
        danger: true,
        confirm: 'Delete',
      }))
    )
      return;
    await api.del(`/api/apks/${a.id}`).catch((e) => toast(e.message, true));
    apks.reload();
  };

  return (
    <>
      <PageHead
        title="Apps (APK distribution)"
        sub="Upload an APK, then install or update it silently on devices."
      >
        {isAdmin && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              hidden
              onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
            />
            <button className="btn" onClick={() => setSendingFile(true)}>
              Send a file…
            </button>{' '}
            <button className="btn primary" disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Icon name="apk" /> {uploading ? 'Uploading…' : 'Upload APK'}
            </button>
          </>
        )}
      </PageHead>
      {info.data && !info.data.https && (
        <div className="warn-box small" style={{ marginBottom: 14 }}>
          <b>Real tablets will refuse these installs</b> while PUBLIC_URL is not https ({info.data.public_url}
          ): FreeKiosk only installs APKs downloaded over HTTPS. Put KioskHub behind a reverse proxy with a
          certificate (Caddy, Nginx Proxy Manager, Traefik) and set PUBLIC_URL to the https address. Silent
          installs also need FreeKiosk to be Device Owner.
        </div>
      )}
      {progress && (
        <div className="card" style={{ marginBottom: 14, padding: 14 }} role="status">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <span className="small">
              {progress.done < 1 ? `Uploading ${progress.name}` : `Processing ${progress.name}…`}
            </span>
            <b className="small">{Math.floor(progress.done * 100)}%</b>
          </div>
          <progress value={progress.done} max={1} style={{ width: '100%' }} aria-label="Upload progress" />
        </div>
      )}
      <ErrorBox error={apks.error} />
      {!apks.data ? (
        <Loading />
      ) : apks.data.length === 0 ? (
        <div className="card">
          <Empty title="No APK uploaded">
            Upload a FreeKiosk release (self-update) or any app you want on your kiosks.
          </Empty>
        </div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>App</th>
                <th>Version</th>
                <th>Size</th>
                <th>Uploaded</th>
                <th>Installs</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {apks.data.map((a) => (
                <tr key={a.id}>
                  <td>
                    <b>{a.package_name || '(unknown package)'}</b>
                    <div className="faint small">{a.filename}</div>
                  </td>
                  <td>
                    {a.version_name || '—'}
                    {a.version_code !== null && <span className="faint small"> ({a.version_code})</span>}
                  </td>
                  <td className="nowrap">{bytes(a.size)}</td>
                  <td className="nowrap small">{ago(a.created_at)}</td>
                  <td>
                    <button className="btn ghost sm" onClick={() => setStatusFor(a)}>
                      <span className="badge good">{a.installed} ok</span>
                      {a.in_progress > 0 && <span className="badge accent">{a.in_progress} running</span>}
                      {a.failed > 0 && <span className="badge critical">{a.failed} failed</span>}
                    </button>
                  </td>
                  <td className="right nowrap">
                    {isAdmin && (
                      <>
                        <button className="btn sm primary" onClick={() => setInstallFor(a)}>
                          Install…
                        </button>{' '}
                        <button
                          className="btn sm icon danger"
                          onClick={() => void del(a)}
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
      {installFor && (
        <InstallDialog
          apk={installFor}
          onClose={() => setInstallFor(null)}
          onDone={() => (setInstallFor(null), apks.reload())}
        />
      )}
      {sendingFile && <SendFileDialog onClose={() => setSendingFile(false)} />}
      {statusFor && <InstallStatus apk={statusFor} onClose={() => setStatusFor(null)} />}
    </>
  );
}

function InstallDialog({ apk, onClose, onDone }: { apk: Apk; onClose: () => void; onDone: () => void }) {
  const { toast } = useUi();
  const [target, setTarget] = useState<TargetValue>({ type: 'group', id: '' });
  const [error, setError] = useState<string | null>(null);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.post<{ commands: unknown[] }>('/api/commands', {
        type: 'install_apk',
        params: { apk_id: apk.id },
        ...targetBody(target),
      });
      toast(`Install queued on ${r.commands.length} device(s)`);
      onDone();
    } catch (err: any) {
      setError(err.message);
    }
  };
  return (
    <Modal
      title={`Install ${apk.package_name} ${apk.version_name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" form="install-form">
            Install
          </button>
        </>
      }
    >
      <form id="install-form" className="stack" onSubmit={send}>
        <ErrorBox error={error} />
        <TargetPicker value={target} onChange={setTarget} />
        <div className="muted small">
          Devices download the APK with their own key at the next heartbeat and report the result. An update
          of FreeKiosk itself restarts the app; its result is reported when it comes back.
        </div>
        <div className="mono small faint">SHA-256 {apk.sha256}</div>
      </form>
    </Modal>
  );
}

function InstallStatus({ apk, onClose }: { apk: Apk; onClose: () => void }) {
  const rows = useApi<any[]>(`/api/apks/${apk.id}/installs`, { live: (e) => e.type === 'command' });
  return (
    <Modal title={`Installs of ${apk.package_name} ${apk.version_name}`} onClose={onClose} wide>
      {!rows.data ? (
        <Loading />
      ) : rows.data.length === 0 ? (
        <div className="empty small">Not sent to any device yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Device</th>
                <th>Status</th>
                <th>Requested</th>
                <th>Finished</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.data.map((r) => (
                <tr key={r.id}>
                  <td>{r.device_name}</td>
                  <td>
                    <CommandStatus status={r.status} />
                  </td>
                  <td className="small">{dateTime(r.created_at)}</td>
                  <td className="small">{dateTime(r.completed_at)}</td>
                  <td className="small">{r.error_message ?? r.result?.install_status ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
