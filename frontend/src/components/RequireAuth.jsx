import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { clearAuthSession, getAuthSession } from '../services/api.js';

const IDLE_MS = 15 * 60 * 1000; // auto sign-out after 15 min without input

function sessionState() {
  const s = getAuthSession();
  const valid = Boolean(s.token) && Number(s.expires || 0) * 1000 > Date.now();
  return { ...s, valid };
}

/**
 * Route guard: nothing on the protected page mounts (no API call, no data, no lazy chunk)
 * until a valid, unexpired session with an allowed role exists. Reacts instantly to
 * sign-out, token expiry, server 401s and idle timeout.
 */
export function RequireAuth({ roles = ['admin'], children }) {
  const location = useLocation();
  const [session, setSession] = useState(sessionState);

  useEffect(() => {
    const sync = () => setSession(sessionState());
    window.addEventListener('ghost:auth', sync);
    window.addEventListener('focus', sync);
    return () => {
      window.removeEventListener('ghost:auth', sync);
      window.removeEventListener('focus', sync);
    };
  }, []);

  useEffect(() => {
    if (!session.valid) return undefined;
    const msLeft = Number(session.expires) * 1000 - Date.now();
    const expiry = setTimeout(() => clearAuthSession(), Math.max(0, Math.min(msLeft, 2 ** 31 - 1)));
    let last = Date.now();
    const bump = () => {
      last = Date.now();
    };
    const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const idle = setInterval(() => {
      if (Date.now() - last > IDLE_MS) clearAuthSession();
    }, 15000);
    return () => {
      clearTimeout(expiry);
      clearInterval(idle);
      evs.forEach((e) => window.removeEventListener(e, bump));
    };
  }, [session.valid, session.expires]);

  if (!session.valid) {
    const next = encodeURIComponent(location.pathname);
    return (
      <>
        <Navigate to={`/login?next=${next}`} replace />
        <div className="auth-redirect" role="status">
          <ShieldCheck size={18} /> Redirecting to secure sign-in…
        </div>
      </>
    );
  }

  if (!roles.includes(session.role)) {
    return (
      <>
        <Navigate to={session.role === 'analyst' ? '/forensics' : '/login'} replace />
        <div className="auth-redirect" role="status">
          <ShieldCheck size={18} /> This console needs the {roles.join(' / ')} role.
        </div>
      </>
    );
  }

  return children;
}
