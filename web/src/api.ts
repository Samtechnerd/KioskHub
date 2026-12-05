export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/'))
      window.dispatchEvent(new Event('kh:unauthorized'));
    throw new ApiError(res.status, data?.error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

/** POST a file, reporting how much of it has reached the server (fetch cannot report upload progress). */
function upload<T>(url: string, body: FormData, onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(0, 'Upload failed: lost the connection to the server'));
    xhr.onload = () => {
      let data: any;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      if (xhr.status === 401) window.dispatchEvent(new Event('kh:unauthorized'));
      reject(new ApiError(xhr.status, data?.error ?? `HTTP ${xhr.status}`));
    };
    xhr.send(body);
  });
}

export const api = {
  upload,
  get: <T = any>(url: string) => request<T>('GET', url),
  post: <T = any>(url: string, body?: unknown) => request<T>('POST', url, body ?? {}),
  put: <T = any>(url: string, body?: unknown) => request<T>('PUT', url, body ?? {}),
  patch: <T = any>(url: string, body?: unknown) => request<T>('PATCH', url, body ?? {}),
  del: <T = any>(url: string) => request<T>('DELETE', url),
};

// ── Types (what the API returns) ───────────────────────────────────────────────
export interface Telemetry {
  sensors?: { temperature_c?: number; humidity?: number; lux?: number; relay?: boolean };
  battery?: { level: number; charging: boolean };
  network?: {
    wifi_ssid?: string | null;
    wifi_signal_dbm?: number | null;
    ethernet_connected?: boolean;
    ip_address?: string | null;
    cellular_connected?: boolean;
    cellular_carrier?: string | null;
  };
  display?: { screen_on?: boolean; brightness?: number };
  app?: { current_url?: string; kiosk_mode?: boolean; device_owner?: boolean; capabilities?: string[] };
  system?: {
    app_version?: string;
    model?: string;
    manufacturer?: string;
    android_version?: string;
    android_id?: string;
    form_factor?: string;
    free_storage_mb?: number;
    free_memory_mb?: number;
    uptime_seconds?: number;
    timezone?: string;
  };
}

export interface Device {
  id: string;
  kind: 'freekiosk' | 'shelly';
  name: string;
  group_id: number | null;
  group_name: string | null;
  profile_id: number | null;
  profile_name: string | null;
  telemetry: Telemetry;
  info: Record<string, any>;
  ip_address: string | null;
  enrolled_at: string;
  last_seen_at: string | null;
  force_unenroll: boolean;
  /** Set while the kiosk shows a maintenance message instead of its page. */
  maintenance: { message: string; since: string; by?: string | null } | null;
  has_agent?: boolean;
  thumb_auto: boolean;
  reported_config_version: number;
  desired_version: number;
  notes: string;
  online: boolean;
  screenshot_id: number | null;
  screenshot_at: string | null;
  pending_commands: number;
  active_alerts: number;
}

export interface DeviceDetail extends Device {
  reported_config: Record<string, any> | null;
  overrides: Record<string, any>;
  config_updated_at: string | null;
  android_id: string | null;
  lan_bridge: boolean;
  lan_address: string | null;
  agent_address: string | null;
  has_agent: boolean;
  has_rest_key: boolean;
  has_pin_override: boolean;
  effective_overlay: Record<string, any>;
  pushes_pin: boolean;
  config_in_sync: boolean;
}

export interface Command {
  id: string;
  device_id: string;
  device_name: string;
  type: string;
  params: Record<string, any>;
  channel: string;
  status: 'pending' | 'sent' | 'success' | 'error' | 'expired' | 'cancelled';
  source: string;
  created_by: string | null;
  created_at: string;
  sent_at: string | null;
  completed_at: string | null;
  result: any;
  error_message: string | null;
}

export interface Group {
  id: number;
  name: string;
  description: string;
  profile_id: number | null;
  profile_name: string | null;
  device_count: number;
  online_count: number;
}

export interface Profile {
  id: number;
  name: string;
  description: string;
  config: Record<string, any>;
  has_pin: boolean;
  updated_at: string;
  group_count: number;
  device_count: number;
}

export interface Me {
  id: number;
  email: string;
  name: string;
  role: 'admin' | 'viewer';
}
