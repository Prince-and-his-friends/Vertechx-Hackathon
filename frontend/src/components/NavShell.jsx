import { NavLink, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  GitBranch,
  LogOut,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
  SearchCode,
} from 'lucide-react';
import {
  clearAuthSession,
  clearFallbackNotice,
  connectLiveBackend,
  getAuthSession,
  getDemoReason,
  getFallbackNotice,
  isMockMode,
  switchToDemoMode,
} from '../services/api.js';
import { useEffect, useState } from 'react';
import { SplashIntro } from './SplashIntro.jsx';
import { wallpaperUrl } from '../lib/wallpaper.js';

const NAV_ITEMS = [
  { to: '/hq', label: 'HQ Console', icon: Activity },
  { to: '/trustee', label: 'Trustee Portal', icon: UserCheck },
  { to: '/forensics', label: 'Forensics Lab', icon: SearchCode },
  { to: '/audit', label: 'Audit & Merkle', icon: GitBranch },
  { to: '/center/1', label: 'Center PWA', icon: Monitor },
];

/**
 * Shared SealVault navigation chrome over the wallpaper stage (plus the one-time sign-in splash).
 */
export function NavShell({ children, rightMeta }) {
  const [mockActive, setMockActive] = useState(() => isMockMode());
  const [demoReason, setDemoReason] = useState(() => getDemoReason());
  const [fallbackNotice, setFallbackNotice] = useState(() => getFallbackNotice());
  const [reconnecting, setReconnecting] = useState(false);
  const navigate = useNavigate();
  const session = getAuthSession();
  const signedIn = Boolean(session.token);

  useEffect(() => {
    const sync = () => {
      setMockActive(isMockMode());
      setDemoReason(getDemoReason());
      setFallbackNotice(getFallbackNotice());
    };
    window.addEventListener('ghost:backend-mode', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('ghost:backend-mode', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const handleSignOut = () => {
    clearAuthSession();
    navigate('/login', { replace: true });
  };

  const handleToggleMode = async () => {
    if (!mockActive) {
      switchToDemoMode();
      return;
    }
    setReconnecting(true);
    try {
      await connectLiveBackend();
    } finally {
      setReconnecting(false);
    }
  };

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      await connectLiveBackend();
    } finally {
      setReconnecting(false);
    }
  };

  return (
    <div className="astra-shell">
      <div className="astra-stage" aria-hidden="true">
        <div className="astra-wallpaper" style={{ backgroundImage: `url(${wallpaperUrl()})` }} />
      </div>
      <div className="astra-vignette" aria-hidden="true" />
      <SplashIntro />

      <header className="astra-topbar">
        <div className="astra-topbar-inner">
          <NavLink to={signedIn ? '/hq' : '/login'} className="astra-brand">
            <span className="astra-brand-mark">
              <ShieldCheck size={18} />
            </span>
            <span>
              <span className="astra-brand-title" style={{ display: 'block' }}>
                SealVault
              </span>
              <span className="astra-brand-sub" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <Sparkles size={10} /> VertechX 14 · ASTRA 2026
              </span>
            </span>
          </NavLink>

          <nav className="astra-nav" aria-label="Primary navigation">
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  `astra-nav-link ${isActive ? 'active' : ''}`.trim()
                }
              >
                <Icon size={15} />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="astra-topbar-meta">
            {rightMeta}
            {signedIn && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={handleSignOut} title="Sign out and lock all consoles">
                <LogOut size={14} /> Sign out
              </button>
            )}
            <button
              type="button"
              className={`btn btn-sm ${mockActive ? 'btn-amber' : 'btn-ghost'}`}
              disabled={reconnecting}
              onClick={handleToggleMode}
              title={mockActive ? 'Switch back to live backend when available' : 'Switch to interactive demo mode'}
            >
              {reconnecting
                ? 'Connecting…'
                : mockActive
                  ? demoReason === 'offline'
                    ? 'Demo Fallback'
                    : 'Demo Mode'
                  : 'Live API'}
            </button>
          </div>
        </div>
        <div className="astra-ticker" aria-hidden="true">
          <span><b>SYS</b> // SEALVAULT</span>
          <span>AES-256-GCM</span>
          <span>SHAMIR <b>3-OF-5</b></span>
          <span>ED25519 SIGNED</span>
          <span>MERKLE <b>1,024</b> LEAVES</span>
          <span className="tick-amber tick-plain">Release gate: server clock (policy gate)</span>
        </div>
      </header>

      <main className="astra-main hud-enter">
        {fallbackNotice && (
          <div className="banner banner-error" role="alert" style={{ marginBottom: 16 }}>
            <div className="row-wrap">
              <AlertTriangle size={17} style={{ flexShrink: 0 }} />
              <span>{fallbackNotice}</span>
            </div>
            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-sm"
                disabled={reconnecting}
                onClick={handleReconnect}
              >
                <RefreshCw size={13} className={reconnecting ? 'spin' : ''} /> Retry Live Backend
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={clearFallbackNotice}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
