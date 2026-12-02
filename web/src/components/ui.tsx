import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { signalBars } from '../format';

// ── Icons (simple strokes, our own) ─────────────────────────────────────────────
const P: Record<string, ReactNode> = {
  devices: (
    <>
      <rect x="5" y="2.5" width="14" height="19" rx="2.5" />
      <path d="M10 18.5h4" />
    </>
  ),
  groups: (
    <>
      <rect x="3" y="4" width="8" height="7" rx="1.5" />
      <rect x="13" y="4" width="8" height="7" rx="1.5" />
      <rect x="3" y="13" width="8" height="7" rx="1.5" />
      <rect x="13" y="13" width="8" height="7" rx="1.5" />
    </>
  ),
  profiles: (
    <>
      <path d="M4 6h10M4 12h16M4 18h8" />
      <circle cx="17" cy="6" r="2" />
      <circle cx="15" cy="18" r="2" />
    </>
  ),
  apk: (
    <>
      <path d="M12 3v12M7 10l5 5 5-5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </>
  ),
  list: (
    <>
      <path d="M8 6h13M8 12h13M8 18h13" />
      <circle cx="4" cy="6" r="1" />
      <circle cx="4" cy="12" r="1" />
      <circle cx="4" cy="18" r="1" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" />
      <path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.8.8 3 2.6 3.5 5.2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  reload: (
    <>
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </>
  ),
  wifi: (
    <>
      <path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0" />
      <circle cx="12" cy="19" r="1" />
    </>
  ),
  ethernet: (
    <>
      <rect x="4" y="6" width="16" height="12" rx="2" />
      <path d="M8 18v-4h8v4M10 14v-2h4v2" />
    </>
  ),
  storage: (
    <>
      <ellipse cx="12" cy="6" rx="8" ry="3" />
      <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6" />
      <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
    </>
  ),
  screen: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  bolt: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  logout: (
    <>
      <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
      <path d="M10 16l-4-4 4-4M6 12h10" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16z" />
    </>
  ),
  play: <path d="M7 4v16l13-8z" />,
  home: (
    <>
      <path d="M3 11 12 4l9 7" />
      <path d="M5 10v10h14V10" />
    </>
  ),
  check: <path d="M5 12l5 5 9-10" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  auto: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
    </>
  ),
  wrench: <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z" />,
  alert: (
    <>
      <path d="M12 3 2 20h20z" />
      <path d="M12 10v4M12 17v.5" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8v.5" />
    </>
  ),
};

export function Icon({ name, size = 18, className }: { name: string; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {P[name]}
    </svg>
  );
}

// ── Modal ───────────────────────────────────────────────────────────────────────
export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn ghost icon sm" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ── Toasts & confirm ────────────────────────────────────────────────────────────
interface ToastMsg {
  id: number;
  text: string;
  error?: boolean;
}
interface ConfirmReq {
  title: string;
  body: ReactNode;
  danger?: boolean;
  confirm?: string;
  resolve: (ok: boolean) => void;
}
const UiCtx = createContext<{
  toast: (text: string, error?: boolean) => void;
  confirm: (
    title: string,
    body: ReactNode,
    opts?: { danger?: boolean; confirm?: string },
  ) => Promise<boolean>;
}>({ toast: () => {}, confirm: async () => false });

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [req, setReq] = useState<ConfirmReq | null>(null);
  const toast = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 6000 : 3500);
  }, []);
  const confirm = useCallback(
    (title: string, body: ReactNode, opts: { danger?: boolean; confirm?: string } = {}) =>
      new Promise<boolean>((resolve) => setReq({ title, body, ...opts, resolve })),
    [],
  );
  const close = (ok: boolean) => {
    req?.resolve(ok);
    setReq(null);
  };
  return (
    <UiCtx.Provider value={{ toast, confirm }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.error ? 'error' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
      {req && (
        <Modal
          title={req.title}
          onClose={() => close(false)}
          footer={
            <>
              <button className="btn" onClick={() => close(false)}>
                Cancel
              </button>
              <button
                className={`btn ${req.danger ? 'danger solid' : 'primary'}`}
                onClick={() => close(true)}
                autoFocus
              >
                {req.confirm ?? 'Confirm'}
              </button>
            </>
          }
        >
          <div>{req.body}</div>
        </Modal>
      )}
    </UiCtx.Provider>
  );
}

export const useUi = () => useContext(UiCtx);

// ── Status glyphs ───────────────────────────────────────────────────────────────
export function Battery({ level, charging }: { level?: number | null; charging?: boolean | null }) {
  if (level == null) return <span className="faint">No battery</span>;
  const cls = level < 20 ? 'low' : level < 40 ? 'mid' : '';
  return (
    <span className={`batt ${cls}`} title={`Battery ${level}%${charging ? ', charging' : ''}`}>
      <span className="shell-b">
        <span className="fill" style={{ width: `${Math.max(4, level)}%` }} />
      </span>
      {level}%{charging && <Icon name="bolt" size={13} />}
    </span>
  );
}

export function SignalBars({ dbm }: { dbm?: number | null }) {
  const n = signalBars(dbm);
  return (
    <span
      className="bars"
      title={dbm == null ? 'No signal data' : `${dbm} dBm`}
      aria-label={`${n} of 4 bars`}
    >
      {[1, 2, 3, 4].map((i) => (
        <i key={i} className={i <= n ? 'on' : ''} style={{ height: `${i * 25}%` }} />
      ))}
    </span>
  );
}

export function OnlineBadge({ online, removing }: { online: boolean; removing?: boolean }) {
  if (removing) return <span className="badge warning">Removing…</span>;
  return online ? (
    <span className="badge good">
      <span className="dot on" /> Online
    </span>
  ) : (
    <span className="badge">
      <span className="dot off" /> Offline
    </span>
  );
}

const STATUS: Record<string, [string, string]> = {
  pending: ['', 'Queued'],
  sent: ['accent', 'Delivered'],
  success: ['good', 'Done'],
  error: ['critical', 'Failed'],
  expired: ['warning', 'Expired'],
  cancelled: ['', 'Cancelled'],
};

export function CommandStatus({ status, error }: { status: string; error?: string | null }) {
  const [cls, label] = STATUS[status] ?? ['', status];
  return (
    <span className={`badge ${cls}`} title={error ?? undefined}>
      {status === 'success' && <Icon name="check" size={12} />}
      {status === 'error' && <Icon name="alert" size={12} />}
      {label}
    </span>
  );
}

export function Loading() {
  return <div className="empty">Loading…</div>;
}

export function ErrorBox({ error }: { error: string | null | undefined }) {
  return error ? <div className="error-box">{error}</div> : null;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="big">{title}</div>
      {children}
    </div>
  );
}
