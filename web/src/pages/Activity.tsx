import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHead } from '../App';
import { dateTime } from '../format';
import { useApi } from '../hooks';
import { ErrorBox, Loading } from '../components/ui';

interface Row {
  id: number;
  ts: string;
  device_id: string | null;
  device_name: string | null;
  kind: string;
  message: string;
  actor: string | null;
}

export function ActivityPage() {
  const [limit, setLimit] = useState(200);
  const [kind, setKind] = useState('');
  const rows = useApi<Row[]>(`/api/activity?limit=${limit}`, { live: (e) => e.type === 'activity' });
  const kinds = [...new Set((rows.data ?? []).map((r) => r.kind))].sort();
  const list = (rows.data ?? []).filter((r) => !kind || r.kind === kind);
  return (
    <>
      <PageHead title="Activity log" sub="Everything that happened across the fleet.">
        <a className="btn" href="/api/activity?format=csv&limit=100000" download>
          Export CSV
        </a>
      </PageHead>
      <div className="row" style={{ marginBottom: 12 }}>
        <select
          style={{ width: 'auto' }}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          aria-label="Kind"
        >
          <option value="">All events</option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={rows.error} />
      {!rows.data ? (
        <Loading />
      ) : (
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Device</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id}>
                  <td className="nowrap small muted">{dateTime(r.ts)}</td>
                  <td>
                    <span className="badge">{r.kind}</span>
                  </td>
                  <td className="nowrap">
                    {r.device_id ? <Link to={`/devices/${r.device_id}`}>{r.device_name}</Link> : '—'}
                  </td>
                  <td>
                    {r.message}
                    {r.actor && <span className="faint small"> · {r.actor}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.data.length >= limit && (
            <div className="empty">
              <button className="btn" onClick={() => setLimit(limit + 500)}>
                Load more
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
