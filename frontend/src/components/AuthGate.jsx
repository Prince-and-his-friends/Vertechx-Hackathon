import { useState } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { clearAuthSession, getAuthSession, isMockMode, login } from '../services/api.js';
import { ErrorBanner } from './ErrorBanner.jsx';
import { GlassCard } from './GlassCard.jsx';
import { StatusBadge } from './StatusBadge.jsx';

/**
 * Compact authentication bar/panel for Admin (HQ) and Analyst (Forensics/Audit) views.
 */
export function AuthGate({ requiredRole = 'admin', onAuthChange }) {
  const [session, setSession] = useState(() => getAuthSession());
  const [username, setUsername] = useState(requiredRole === 'analyst' ? 'analyst' : 'admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const hasAccess =
    Boolean(session.token) &&
    (requiredRole === 'analyst'
      ? session.role === 'analyst' || session.role === 'admin'
      : session.role === 'admin');

  const handleLogin = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await login(username.trim(), password);
      setSession(next);
      setPassword('');
      onAuthChange?.(next);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    clearAuthSession();
    const empty = { token: null, role: null, expires: 0 };
    setSession(empty);
    onAuthChange?.(empty);
  };

  if (hasAccess) {
    return (
      <div className="row-wrap">
        <StatusBadge label={`Signed in: ${session.role}`} tone="cyan" />
        <button type="button" className="btn btn-sm btn-ghost" onClick={handleLogout}>
          <LogOut size={14} /> Sign out
        </button>
      </div>
    );
  }

  return (
    <GlassCard
      title={requiredRole === 'admin' ? 'Admin Authentication' : 'Analyst / Admin Authentication'}
      subtitle={
        isMockMode()
          ? 'Mock mode active: enter any password to test authenticated actions.'
          : 'Sign in with your HQ or analyst credentials to unlock protected controls.'
      }
      icon={KeyRound}
    >
      <div className="stack-md">
        <ErrorBanner error={error} onDismiss={() => setError(null)} />
        <form onSubmit={handleLogin} className="row-wrap" style={{ alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 160px' }}>
            <label className="field-label" htmlFor={`auth-user-${requiredRole}`}>
              Username
            </label>
            <input
              id={`auth-user-${requiredRole}`}
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </div>
          <div style={{ flex: '1 1 160px' }}>
            <label className="field-label" htmlFor={`auth-pass-${requiredRole}`}>
              Password
            </label>
            <input
              id={`auth-pass-${requiredRole}`}
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder={isMockMode() ? 'Any value in mock mode' : 'Enter password'}
              required={!isMockMode()}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </GlassCard>
  );
}
