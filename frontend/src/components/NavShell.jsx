import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, ShieldCheck } from 'lucide-react';
import { clearAuthSession, getAuthSession } from '../services/api.js';

const ADMIN_NAV = [
  { to: '/hq', label: 'Console' },
  { to: '/forensics', label: 'Forensics' },
  { to: '/audit', label: 'Audit' },
  { to: '/trustee', label: 'Trustee app' },
  { to: '/center/1', label: 'Center app' },
];

const ANALYST_NAV = [
  { to: '/forensics', label: 'Forensics' },
  { to: '/audit', label: 'Audit' },
];

const ROLE_NAMES = { admin: 'HQ administrator', analyst: 'Forensic analyst' };

/**
 * App frame. Staff see navigation for their role only; trustees and exam centers
 * (card-authenticated, no staff session) see just the product name and where they are.
 */
export function NavShell({ children, rightMeta }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const session = getAuthSession();
  const signedIn = Boolean(session.token);
  const nav = !signedIn ? [] : session.role === 'admin' ? ADMIN_NAV : ANALYST_NAV;
  const home = !signedIn ? '/login' : session.role === 'admin' ? '/hq' : '/forensics';
  const publicContext = signedIn
    ? null
    : pathname.startsWith('/center')
      ? 'Exam center'
      : pathname.startsWith('/trustee')
        ? 'Trustee portal'
        : null;

  const handleSignOut = () => {
    clearAuthSession();
    navigate('/login', { replace: true });
  };

  return (
    <div className="astra-shell">
      <header className="astra-topbar">
        <div className="astra-topbar-inner">
          <NavLink to={home} className="astra-brand">
            <span className="astra-brand-mark" aria-hidden="true">
              <ShieldCheck size={16} />
            </span>
            <span>GHOST PAPER</span>
          </NavLink>

          {publicContext && <span className="astra-context">{publicContext}</span>}

          {nav.length > 0 && (
            <nav className="astra-nav" aria-label="Main">
              {nav.map(({ to, label }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) => `astra-nav-link ${isActive ? 'active' : ''}`.trim()}
                >
                  {label}
                </NavLink>
              ))}
            </nav>
          )}

          <div className="astra-topbar-meta">
            {rightMeta}
            {signedIn && (
              <>
                <span className="astra-account">{ROLE_NAMES[session.role] || session.role}</span>
                <button type="button" className="btn btn-sm btn-ghost" onClick={handleSignOut}>
                  <LogOut size={14} aria-hidden="true" /> Sign out
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="astra-main hud-enter">{children}</main>

      <footer className="app-footer">
        <span>GHOST PAPER</span>
        <span>VertechX 14 · ASTRA 2026</span>
      </footer>
    </div>
  );
}
