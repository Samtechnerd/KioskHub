import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api, type Me } from './api';
import { BRAND } from '../../src/shared/brand';
import { Icon, UiProvider } from './components/ui';
import { closeLive, useApi } from './hooks';
import { getTheme, NEXT_THEME, setTheme, THEME_LABEL, type Theme } from './theme';
import { LoginPage } from './pages/Login';
import { DevicesPage } from './pages/Devices';
import { DevicePage } from './pages/Device';
import { GroupsPage } from './pages/Groups';
import { ProfilesPage } from './pages/Profiles';
import { ApksPage } from './pages/Apks';
import { SchedulesPage } from './pages/Schedules';
import { AlertsPage } from './pages/Alerts';
import { ActivityPage } from './pages/Activity';
import { UsersPage } from './pages/Users';
import { SettingsPage } from './pages/Settings';

interface AuthState {
  me: Me | null;
  refresh: () => Promise<void>;
  isAdmin: boolean;
}
const AuthCtx = createContext<AuthState>({ me: null, refresh: async () => {}, isAdmin: false });
export const useAuth = () => useContext(AuthCtx);

export function App() {
  const [state, setState] = useState<{ loaded: boolean; me: Me | null; setup: boolean }>({
    loaded: false,
    me: null,
    setup: false,
  });
  const refresh = useCallback(async () => {
    try {
      const s = await api.get<{ setupRequired: boolean; user: Me | null }>('/api/auth/status');
      setState({ loaded: true, me: s.user, setup: s.setupRequired });
    } catch {
      setState({ loaded: true, me: null, setup: false });
    }
  }, []);
  useEffect(() => {
    void refresh();
    const onUnauth = () => void refresh();
    window.addEventListener('kh:unauthorized', onUnauth);
    return () => window.removeEventListener('kh:unauthorized', onUnauth);
  }, [refresh]);

  if (!state.loaded) return null;
  return (
    <UiProvider>
      <AuthCtx.Provider value={{ me: state.me, refresh, isAdmin: state.me?.role === 'admin' }}>
        <BrowserRouter>
          {state.me ? <Shell /> : <LoginPage setup={state.setup} onDone={refresh} />}
        </BrowserRouter>
      </AuthCtx.Provider>
    </UiProvider>
  );
}

const NAV: { to: string; label: string; icon: string; admin?: boolean }[] = [
  { to: '/', label: 'Devices', icon: 'devices' },
  { to: '/groups', label: 'Groups', icon: 'groups' },
  { to: '/profiles', label: 'Profiles', icon: 'profiles' },
  { to: '/apks', label: 'Apps (APK)', icon: 'apk' },
  { to: '/schedules', label: 'Schedules', icon: 'clock' },
  { to: '/alerts', label: 'Alerts', icon: 'bell' },
  { to: '/activity', label: 'Activity', icon: 'list' },
];

function Shell() {
  const { me, refresh, isAdmin } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  const info = useApi<{ alerts: number }>('/api/info', { live: (e) => e.type === 'alert', pollMs: 60000 });

  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    closeLive();
    await refresh();
  };

  const link = (n: (typeof NAV)[number]) => (
    <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => (isActive ? 'active' : '')}>
      <Icon name={n.icon} />
      {n.label}
      {n.to === '/alerts' && !!info.data?.alerts && (
        <span className="badge critical" style={{ marginLeft: 'auto' }}>
          {info.data.alerts}
        </span>
      )}
    </NavLink>
  );

  return (
    <div className="shell">
      <aside className={`nav ${open ? 'open' : ''}`}>
        <div className="brand">
          <img src="/favicon.svg" alt="" />
          {BRAND.name}
        </div>
        <nav>
          {NAV.map(link)}
          <div className="sep" />
          {isAdmin && link({ to: '/users', label: 'Users', icon: 'users' })}
          {link({ to: '/settings', label: 'Settings & API', icon: 'settings' })}
        </nav>
        <div className="me">
          <b>{me?.name || me?.email}</b>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span>{me?.role === 'admin' ? 'Administrator' : 'Viewer (read-only)'}</span>
            <span className="row" style={{ gap: 2 }}>
              <ThemeButton />
              <button className="btn ghost sm icon" onClick={logout} title="Sign out" aria-label="Sign out">
                <Icon name="logout" size={16} />
              </button>
            </span>
          </div>
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <div className="main">
        <div className="topbar">
          <button className="btn ghost icon" onClick={() => setOpen(true)} aria-label="Menu">
            <Icon name="menu" />
          </button>
          <span className="title">{BRAND.name}</span>
        </div>
        <main className="content">
          <Routes>
            <Route path="/" element={<DevicesPage />} />
            <Route path="/devices/:id" element={<DevicePage />} />
            <Route path="/groups" element={<GroupsPage />} />
            <Route path="/profiles" element={<ProfilesPage />} />
            <Route path="/apks" element={<ApksPage />} />
            <Route path="/schedules" element={<SchedulesPage />} />
            <Route path="/alerts" element={<AlertsPage />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="/users" element={isAdmin ? <UsersPage /> : <Navigate to="/" />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · ${BRAND.name}`;
  }, [title]);
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <div className="sub">{sub}</div>}
      </div>
      <div className="spacer" />
      {children}
    </div>
  );
}

/** Cycles the dashboard theme: follow the system, light, dark. */
function ThemeButton() {
  const [theme, setThemeState] = useState<Theme>(getTheme);
  const next = NEXT_THEME[theme];
  return (
    <button
      className="btn ghost sm icon"
      onClick={() => {
        setTheme(next);
        setThemeState(next);
      }}
      title={`${THEME_LABEL[theme]} (click for ${next === 'auto' ? 'system' : next})`}
      aria-label={THEME_LABEL[theme]}
    >
      <Icon name={theme === 'auto' ? 'auto' : theme === 'light' ? 'sun' : 'moon'} size={16} />
    </button>
  );
}
