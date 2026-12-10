import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { getAuthSession, isMockMode, login } from '../services/api.js';
import { ScrambleText } from '../components/ScrambleText.jsx';
import { usePageTitle } from '../lib/usePageTitle.js';
import '../styles/login.css';

// Only these internal destinations are honoured (no open redirect via ?next=).
const SAFE_NEXT = { '/hq': 'admin', '/forensics': 'analyst', '/audit': 'analyst' };
const LOCK_KEY = 'ghost_login_lock';
const MAX_FAILS = 5;

function readLock() {
  try {
    return JSON.parse(sessionStorage.getItem(LOCK_KEY) || 'null') || { fails: 0, until: 0 };
  } catch {
    return { fails: 0, until: 0 };
  }
}

function writeLock(v) {
  try {
    sessionStorage.setItem(LOCK_KEY, JSON.stringify(v));
  } catch {
    // storage unavailable: the in-memory lock still applies for this page
  }
}

function destinationFor(role, next) {
  if (next && SAFE_NEXT[next]) {
    if (role === 'admin' || SAFE_NEXT[next] === 'analyst') return next;
  }
  return role === 'admin' ? '/hq' : '/forensics';
}

export default function LoginPage() {
  usePageTitle('Sign in');
  const navigate = useNavigate();
  const location = useLocation();
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const rawNext = params.get('next');
  const next = rawNext && SAFE_NEXT[rawNext] ? rawNext : null;
  const reason = params.get('reason');
  const mock = isMockMode();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [lock, setLock] = useState(readLock);
  const [now, setNow] = useState(() => Date.now());

  const locked = lock.until > now;
  const lockLeft = Math.max(0, Math.ceil((lock.until - now) / 1000));

  useEffect(() => {
    if (!locked) return undefined;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [locked]);

  const session = getAuthSession();
  if (session.token && Number(session.expires || 0) * 1000 > Date.now()) {
    return <Navigate to={destinationFor(session.role, next)} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (busy || locked) return;
    setBusy(true);
    setError(null);
    try {
      const res = await login(username.trim(), password);
      writeLock({ fails: 0, until: 0 });
      setPassword('');
      navigate(destinationFor(res.role, next), { replace: true });
    } catch (err) {
      setPassword('');
      if (err?.code === 'RATE_LIMITED') {
        const until = Date.now() + Number(err.extra?.retry_after || 30) * 1000;
        const v = { fails: lock.fails, until };
        writeLock(v);
        setLock(v);
        setNow(Date.now());
        setError(err.message || 'Too many attempts. Try again shortly.');
      } else if (err?.code === 'NOT_AUTHENTICATED' || err?.status === 401 || err?.status === 422) {
        const fails = lock.fails + 1;
        const until = fails >= MAX_FAILS ? Date.now() + Math.min(300, 30 * 2 ** (fails - MAX_FAILS)) * 1000 : 0;
        const v = { fails, until };
        writeLock(v);
        setLock(v);
        setNow(Date.now());
        setError(until ? 'Too many failed attempts. Sign-in is paused.' : 'Incorrect username or password.');
      } else {
        setError(err?.message || 'Sign-in failed. Check your connection and try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = !busy && !locked && username.trim() && (mock || password);

  return (
    <div className="login-root">
      <div className="login-bg" aria-hidden="true">
        <div className="neb neb-a" />
        <div className="neb neb-b" />
      </div>
      <div className="login-shade" aria-hidden="true" />

      <main className="login-main">
        <section className="login-panel" aria-labelledby="login-heading">
          <div className="login-brand">
            <span className="astra-brand-mark" aria-hidden="true">
              <ShieldCheck size={16} />
            </span>
            <ScrambleText text="GHOST PAPER" className="login-wordmark" duration={900} />
          </div>

          <h1 id="login-heading" className="login-title">
            Sign in
          </h1>
          <p className="login-desc">For HQ administrators and forensic analysts.</p>

          {reason && (
            <p className="banner banner-info login-banner" role="status">
              Your session ended. Sign in again.
            </p>
          )}
          {mock && (
            <p className="banner banner-warn login-banner">
              Demo data is on. Use <b>admin</b> or <b>analyst</b> with any password.
            </p>
          )}

          <form onSubmit={handleSubmit} className="login-form" noValidate>
            <div className="login-field">
              <label className="field-label" htmlFor="login-user">
                Username
              </label>
              <input
                id="login-user"
                className="input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={64}
                required
              />
            </div>

            <div className="login-field">
              <label className="field-label" htmlFor="login-pass">
                Password
              </label>
              <div className="login-pass-wrap">
                <input
                  id="login-pass"
                  className="input"
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyUp={(e) => setCapsOn(Boolean(e.getModifierState?.('CapsLock')))}
                  autoComplete="current-password"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={256}
                  required={!mock}
                  aria-describedby={capsOn ? 'login-caps' : undefined}
                />
                <button
                  type="button"
                  className="login-eye"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                  aria-pressed={showPw}
                >
                  {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {capsOn && (
                <p id="login-caps" className="login-hint">
                  Caps Lock is on.
                </p>
              )}
            </div>

            {error && (
              <p className="banner banner-error login-banner" role="alert">
                <AlertTriangle size={15} aria-hidden="true" /> {error}
              </p>
            )}

            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={!canSubmit}>
              {locked ? (
                <>
                  <Lock size={16} aria-hidden="true" /> Try again in {lockLeft}s
                </>
              ) : busy ? (
                <>
                  <span className="login-spinner" aria-hidden="true" /> Signing in…
                </>
              ) : (
                'Sign in'
              )}
            </button>
          </form>

          <p className="login-other">
            Trustees and exam centers don&apos;t need an account. Open the <Link to="/trustee">trustee portal</Link> or
            the <Link to="/center/401">exam center app</Link>.
          </p>
        </section>
      </main>

      <footer className="login-footer">VertechX 14 · ASTRA 2026</footer>
    </div>
  );
}
