import { useState } from 'react';
import { api } from '../api';
import { BRAND } from '../../../src/shared/brand';
import { ErrorBox } from '../components/ui';

export function LoginPage({ setup, onDone }: { setup: boolean; onDone: () => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setup && password !== password2) return setError('The passwords do not match');
    setBusy(true);
    try {
      if (setup) await api.post('/api/auth/setup', { email, name, password });
      else await api.post('/api/auth/login', { email, password });
      await onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <form className="card auth-card stack" onSubmit={submit}>
        <div>
          <div className="brand">
            <img src="/favicon.svg" alt="" />
            {BRAND.name}
          </div>
          <div className="muted">{setup ? 'Create the first administrator account.' : BRAND.tagline}</div>
        </div>
        <ErrorBox error={error} />
        <label className="field">
          Email or user name
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            required
            autoFocus
          />
        </label>
        {setup && (
          <label className="field">
            Display name <span className="hint">optional</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="field">
          Password {setup && <span className="hint">at least 8 characters</span>}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={setup ? 'new-password' : 'current-password'}
            required
            minLength={setup ? 8 : undefined}
          />
        </label>
        {setup && (
          <label className="field">
            Repeat password
            <input
              type="password"
              value={password2}
              onChange={(e) => setPassword2(e.target.value)}
              autoComplete="new-password"
              required
            />
          </label>
        )}
        <button className="btn primary" disabled={busy}>
          {busy ? 'Please wait…' : setup ? 'Create account' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
