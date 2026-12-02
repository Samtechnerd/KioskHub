import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

type LiveEvent = { type: string; id?: string; deviceId?: string };
type Listener = (e: LiveEvent) => void;

// One EventSource for the whole app, shared by every hook.
const listeners = new Set<Listener>();
let source: EventSource | null = null;

function ensureSource() {
  if (source) return;
  source = new EventSource('/api/events');
  source.onmessage = (m) => {
    try {
      const e = JSON.parse(m.data) as LiveEvent;
      listeners.forEach((l) => l(e));
    } catch {
      /* ignore */
    }
  };
}

export function closeLive() {
  source?.close();
  source = null;
}

/** Call `fn` on every server event that `match` accepts (debounced). */
export function useLive(match: (e: LiveEvent) => boolean, fn: () => void, delay = 400) {
  const fnRef = useRef(fn);
  const matchRef = useRef(match);
  fnRef.current = fn;
  matchRef.current = match;
  useEffect(() => {
    ensureSource();
    let t: ReturnType<typeof setTimeout> | null = null;
    const l: Listener = (e) => {
      if (!matchRef.current(e)) return;
      if (t) return;
      t = setTimeout(() => {
        t = null;
        fnRef.current();
      }, delay);
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
      if (t) clearTimeout(t);
    };
  }, [delay]);
}

/** Fetch JSON, refetch on demand, on live events, and every `pollMs` as a safety net. */
export function useApi<T>(
  url: string | null,
  opts: { live?: (e: LiveEvent) => boolean; pollMs?: number } = {},
): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const urlRef = useRef(url);
  urlRef.current = url;

  const reload = useCallback(() => {
    const u = urlRef.current;
    if (!u) return;
    api
      .get<T>(u)
      .then((d) => {
        if (urlRef.current === u) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    setLoading(true);
    reload();
  }, [url, reload]);

  useLive(opts.live ?? (() => false), reload);

  useEffect(() => {
    if (!opts.pollMs) return;
    const t = setInterval(reload, opts.pollMs);
    return () => clearInterval(t);
  }, [opts.pollMs, reload]);

  return { data, error, loading, reload };
}

/** Re-render every `ms` (for "x seconds ago" labels). */
export function useTick(ms = 10000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}
