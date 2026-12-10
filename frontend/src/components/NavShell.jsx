import { NavLink, useNavigate } from 'react-router-dom';
import {
  Activity,
  GitBranch,
  LogOut,
  Monitor,
  ShieldCheck,
  Sparkles,
  UserCheck,
  SearchCode,
} from 'lucide-react';
import { clearAuthSession, getAuthSession, isMockMode, setMockModePreference } from '../services/api.js';
import { useState } from 'react';

const NAV_ITEMS = [
  { to: '/hq', label: 'HQ Console', icon: Activity },
  { to: '/trustee', label: 'Trustee Portal', icon: UserCheck },
  { to: '/forensics', label: 'Forensics Lab', icon: SearchCode },
  { to: '/audit', label: 'Audit & Merkle', icon: GitBranch },
  { to: '/center/1', label: 'Center PWA', icon: Monitor },
];

/**
 * Shared VertechX ASTRA navigation chrome + cosmic CSS starfield stage.
 */
export function NavShell({ children, rightMeta }) {
  const [mockActive, setMockActive] = useState(() => isMockMode());
  const navigate = useNavigate();
  const session = getAuthSession();
  const signedIn = Boolean(session.token);

  const handleSignOut = () => {
    clearAuthSession();
    navigate('/login', { replace: true });
  };

  const handleToggleMock = () => {
    const next = !mockActive;
    clearAuthSession(); // never carry a mock token into the live API (or vice versa)
    setMockModePreference(next);
    setMockActive(next);
    window.location.reload();
  };

  return (
    <div className="astra-shell">
      <div className="astra-stage" aria-hidden="true">
        <div className="astra-stars" />
        <div className="astra-stars-far" />
        <div className="astra-grid" />
        <div className="astra-limb" />
      </div>
      <div className="astra-vignette" aria-hidden="true" />
      <div className="astra-grain" aria-hidden="true" />

      <header className="astra-topbar">
        <div className="astra-topbar-inner">
          <NavLink to={signedIn ? '/hq' : '/login'} className="astra-brand">
            <span className="astra-brand-mark">
              <ShieldCheck size={18} />
            </span>
            <span>
              <span className="astra-brand-title" style={{ display: 'block' }}>
                GHOST PAPER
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
              onClick={handleToggleMock}
              title="Toggle temporary mock fixtures when backend is offline"
            >
              {mockActive ? 'MOCK DATA ON' : 'LIVE API'}
            </button>
          </div>
        </div>
        <div className="astra-ticker" aria-hidden="true">
          <span><b>SYS</b> // GHOST PAPER</span>
          <span>AES-256-GCM</span>
          <span>SHAMIR <b>3-OF-5</b></span>
          <span>ED25519 SIGNED</span>
          <span>MERKLE <b>1,024</b> LEAVES</span>
          <span className="tick-amber">RELEASE GATE: SERVER CLOCK</span>
        </div>
      </header>

      <main className="astra-main hud-enter">{children}</main>
    </div>
  );
}
