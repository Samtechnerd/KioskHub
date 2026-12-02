import type { Device, Group } from '../api';
import { useApi } from '../hooks';

export interface TargetValue {
  type: 'device' | 'group' | 'all';
  id: string;
}

export function TargetPicker({
  value,
  onChange,
}: {
  value: TargetValue;
  onChange: (v: TargetValue) => void;
}) {
  const devices = useApi<Device[]>('/api/devices');
  const groups = useApi<Group[]>('/api/groups');
  return (
    <div className="form-grid">
      <label className="field">
        Target
        <select
          value={value.type}
          onChange={(e) => onChange({ type: e.target.value as TargetValue['type'], id: '' })}
        >
          <option value="all">All devices</option>
          <option value="group">A group</option>
          <option value="device">One device</option>
        </select>
      </label>
      {value.type !== 'all' && (
        <label className="field">
          {value.type === 'group' ? 'Group' : 'Device'}
          <select required value={value.id} onChange={(e) => onChange({ ...value, id: e.target.value })}>
            <option value="">Choose…</option>
            {value.type === 'group'
              ? (groups.data ?? []).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.device_count})
                  </option>
                ))
              : (devices.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
          </select>
        </label>
      )}
    </div>
  );
}

export const targetBody = (t: TargetValue) =>
  t.type === 'all' ? { all: true } : t.type === 'group' ? { group_id: Number(t.id) } : { device_ids: [t.id] };
