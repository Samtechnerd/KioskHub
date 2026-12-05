import { useState } from 'react';
import { api, type Device } from '../api';
import { useApi } from '../hooks';
import { ErrorBox, Loading, Modal } from './ui';

interface Result {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
}

/** Put any file in the Downloads folder of tablets that have KioskHub Agent. */
export function SendFileDialog({ onClose }: { onClose: () => void }) {
  const devices = useApi<Device[]>('/api/devices');
  const [file, setFile] = useState<File | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = progress !== null;
  const tablets = devices.data?.filter((d) => d.kind !== 'shelly');

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    const fd = new FormData();
    fd.append('device_ids', picked.join(','));
    fd.append('file', file);
    setError(null);
    setResults(null);
    setProgress(0);
    try {
      const r = await api.upload<{ results: Result[] }>('/api/files', fd, setProgress);
      setResults(r.results);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setProgress(null);
    }
  };

  return (
    <Modal
      title="Send a file"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn primary" form="send-file" disabled={busy || !file || !picked.length}>
            {busy ? 'Sending…' : 'Send'}
          </button>
        </>
      }
    >
      <form id="send-file" className="stack" onSubmit={send}>
        <ErrorBox error={error ?? devices.error} />
        <input
          type="file"
          aria-label="File to send"
          disabled={busy}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        {!tablets ? (
          <Loading />
        ) : (
          tablets.map((d) => (
            <label key={d.id} className="row" style={{ gap: 8 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                disabled={busy || !d.has_agent}
                checked={picked.includes(d.id)}
                onChange={(e) =>
                  setPicked(e.target.checked ? [...picked, d.id] : picked.filter((i) => i !== d.id))
                }
              />
              <span>{d.name}</span>
              {!d.has_agent && <span className="faint small">KioskHub Agent not paired</span>}
            </label>
          ))
        )}
        {busy && (
          <div role="status">
            <div className="small">
              {progress < 1 ? `Uploading ${Math.floor(progress * 100)}%` : 'Sending to the tablets…'}
            </div>
            <progress value={progress} max={1} style={{ width: '100%' }} aria-label="Upload progress" />
          </div>
        )}
        {results?.map((r) => (
          <div key={r.id} className="small">
            <span className={`badge ${r.ok ? 'good' : 'critical'}`}>{r.ok ? 'sent' : 'failed'}</span>{' '}
            <b>{r.name}</b>: {r.detail}
          </div>
        ))}
        <div className="muted small">The file is saved in each tablet's Downloads folder.</div>
      </form>
    </Modal>
  );
}
