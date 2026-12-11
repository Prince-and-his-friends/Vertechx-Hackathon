import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Eye,
  EyeOff,
  Fingerprint,
  GitBranch,
  KeyRound,
  Lock,
  Monitor,
  QrCode,
  SearchCode,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import {
  clearAuthSession,
  clearFallbackNotice,
  connectLiveBackend,
  getAuthSession,
  getBackendUrl,
  getFallbackNotice,
  hasExplicitModePreference,
  isMockMode,
  login,
  probeBackendHealth,
  setBackendUrl,
  switchToDemoMode,
} from '../services/api.js';
import { ScrambleText } from '../components/ScrambleText.jsx';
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
    // ignore
  }
}

function destinationFor(role, next) {
  if (next && SAFE_NEXT[next]) {
    if (role === 'admin' || SAFE_NEXT[next] === 'analyst') return next;
  }
  return role === 'admin' ? '/hq' : '/forensics';
}

const FEATURES = [
  { icon: KeyRound, label: 'Shamir 3-of-5' },
  { icon: Lock, label: 'AES-256-GCM' },
  { icon: Fingerprint, label: 'Ed25519 signed' },
  { icon: GitBranch, label: 'Merkle anchored' },
  { icon: QrCode, label: 'Offline QR / SMS' },
  { icon: SearchCode, label: 'Leak forensics' },
];

/** Warp starfield: a few hundred 2D points flying toward the viewer (cheap, pauses when hidden). */
function useWarpStars(canvasRef) {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const small = window.innerWidth < 768;
    const N = small ? 150 : 280;
    const tints = ['255,255,255', '255,255,255', '255,255,255', '186,230,253', '251,207,232', '253,230,138'];
    let w = 0;
    let h = 0;
    const stars = Array.from({ length: N }, () => ({
      x: (Math.random() * 2 - 1) * 1.2,
      y: (Math.random() * 2 - 1) * 1.2,
      z: Math.random(),
      tint: tints[(Math.random() * tints.length) | 0],
      ph: Math.random() * Math.PI * 2,
    }));
    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const ptr = { x: 0, y: 0, tx: 0, ty: 0 };
    const onMove = (e) => {
      ptr.tx = (e.clientX / w - 0.5) * 2;
      ptr.ty = (e.clientY / h - 0.5) * 2;
    };
    window.addEventListener('pointermove', onMove, { passive: true });

    let raf = 0;
    let last = performance.now();
    let t = 0;
    const draw = (now) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      t += dt;
      ptr.x += (ptr.tx - ptr.x) * 0.05;
      ptr.y += (ptr.ty - ptr.y) * 0.05;
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2 - ptr.x * 24;
      const cy = h * 0.42 - ptr.y * 16;
      const scale = Math.max(w, h) * 0.5;
      for (const s of stars) {
        const pz = s.z;
        if (!reduce) s.z -= dt * 0.055;
        if (s.z <= 0.03) {
          s.x = (Math.random() * 2 - 1) * 1.2;
          s.y = (Math.random() * 2 - 1) * 1.2;
          s.z = 1;
          continue;
        }
        const sx = cx + (s.x / s.z) * scale;
        const sy = cy + (s.y / s.z) * scale;
        if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) {
          s.z = 1;
          continue;
        }
        const k = 1 - s.z;
        const twinkle = 0.72 + 0.28 * Math.sin(t * 2.4 + s.ph);
        const a = Math.min(1, k * 1.25) * twinkle;
        const size = 0.4 + k * 2.1;
        ctx.strokeStyle = `rgba(${s.tint},${a})`;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        const px = cx + (s.x / pz) * scale;
        const py = cy + (s.y / pz) * scale;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(sx + 0.01, sy + 0.01);
        ctx.stroke();
      }
      if (!reduce) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    const onVis = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
      } else if (!reduce) {
        last = performance.now();
        raf = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [canvasRef]);
}

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const rawNext = params.get('next');
  const next = rawNext && SAFE_NEXT[rawNext] ? rawNext : null;

  const [role, setRole] = useState(next && SAFE_NEXT[next] === 'analyst' ? 'analyst' : 'admin');
  const [username, setUsername] = useState(next && SAFE_NEXT[next] === 'analyst' ? 'analyst' : 'admin');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [lock, setLock] = useState(readLock);
  const [now, setNow] = useState(() => Date.now());
  const [mock, setMock] = useState(() => isMockMode());
  const [fallbackNotice, setFallbackNotice] = useState(() => getFallbackNotice());
  const [tunnelOpen, setTunnelOpen] = useState(false);
  const [tunnelUrl, setTunnelUrl] = useState(() => getBackendUrl());
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const canvasRef = useRef(null);

  useWarpStars(canvasRef);

  useEffect(() => {
    const sync = () => {
      setMock(isMockMode());
      setFallbackNotice(getFallbackNotice());
      setTunnelUrl(getBackendUrl());
    };
    window.addEventListener('ghost:backend-mode', sync);
    window.addEventListener('storage', sync);
    if (!hasExplicitModePreference()) {
      probeBackendHealth({ timeoutMs: 2500 });
    }
    return () => {
      window.removeEventListener('ghost:backend-mode', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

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

  const pickRole = (r) => {
    setRole(r);
    setUsername(r);
    setError(null);
  };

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
        setError({ tone: 'lock', text: err.message });
      } else if (err?.code === 'NOT_AUTHENTICATED' || err?.status === 401 || err?.status === 422) {
        const fails = lock.fails + 1;
        const until = fails >= MAX_FAILS ? Date.now() + Math.min(300, 30 * 2 ** (fails - MAX_FAILS)) * 1000 : 0;
        const v = { fails, until };
        writeLock(v);
        setLock(v);
        setNow(Date.now());
        setError({
          tone: 'error',
          text: until ? 'Too many failed attempts. Sign-in is paused.' : 'Invalid credentials.',
        });
      } else {
        setError({ tone: 'error', text: err?.message || 'Sign-in failed. Check the connection.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleMock = async () => {
    if (!mock) {
      clearAuthSession();
      switchToDemoMode();
      setMock(true);
      return;
    }
    setTunnelBusy(true);
    try {
      const res = await connectLiveBackend();
      setMock(!res.ok);
      if (!res.ok) setTunnelOpen(true);
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleConnectTunnel = async (e) => {
    e.preventDefault();
    setTunnelBusy(true);
    setError(null);
    try {
      const res = await connectLiveBackend(tunnelUrl);
      if (res.ok) {
        clearFallbackNotice();
        setTunnelOpen(false);
      } else {
        setError({ tone: 'error', text: res.error?.message || 'Backend tunnel unreachable.' });
      }
    } catch (err) {
      setError({ tone: 'error', text: err?.message || 'Invalid HTTPS tunnel URL.' });
    } finally {
      setTunnelBusy(false);
    }
  };

  const reason = params.get('reason');

  return (
    <div className="login-root">
      <div className="login-bg" aria-hidden="true">
        <div className="neb neb-a" />
        <div className="neb neb-b" />
      </div>
      <canvas ref={canvasRef} className="login-stars" aria-hidden="true" />
      <div className="login-beam" aria-hidden="true" />
      <div className="login-grid" aria-hidden="true">
        <span className="plus p1" />
        <span className="plus p2" />
        <span className="plus p3" />
        <span className="plus p4" />
      </div>
      <div className="login-shade" aria-hidden="true" />

      <header className="login-top">
        <div className="login-brand">
          <span className="astra-brand-mark">
            <ShieldCheck size={18} />
          </span>
          <span className="login-brand-text">
            <b>SealVault</b>
            <small>VertechX 14 · ASTRA 2026</small>
          </span>
        </div>
        <span className="login-secure-pill">
          <span className="live-dot" style={{ background: 'var(--verify)' }} /> Secure channel · session-scoped
        </span>
      </header>

      <main className="login-main">
        <p className="login-eyebrow">Introducing · leak-proof exam release</p>
        <h1 className="login-title">
          <ScrambleText text="SealVault" duration={1100} />
        </h1>
        <p className="login-sub">
          Question papers stay sealed until a 3-of-5 trustee quorum releases them.
          <br className="hide-sm" /> Any leak is traced to a paper copy, never to a guilty person.
        </p>

        <div className="login-stage">
          <Link to="/trustee" className="login-side login-side-left prox" aria-label="Open Trustee Portal">
            <span className="side-icon">
              <UserCheck size={18} />
            </span>
            <strong>Trustee Portal</strong>
            <span className="side-sub">Approve with your Ed25519 card</span>
            <span className="side-pips" aria-hidden="true">
              <i className="on" />
              <i className="on" />
              <i />
            </span>
            <span className="side-field" aria-hidden="true">Scan trustee QR card</span>
            <span className="side-cta">
              Open <ArrowRight size={14} />
            </span>
          </Link>

          <section className="login-card" aria-labelledby="login-heading">
            <div className="login-card-icon" aria-hidden="true">
              <Lock size={20} />
            </div>
            <h2 id="login-heading" className="login-card-title">
              Sign in to Mission Control
            </h2>
            {reason && <p className="login-note">Your session ended. Sign in again.</p>}
            {fallbackNotice && <p className="login-error error" role="alert"><AlertTriangle size={14} /> {fallbackNotice}</p>}

            <div className="login-roles" role="tablist" aria-label="Choose role">
              <button
                type="button"
                role="tab"
                aria-selected={role === 'admin'}
                className={`login-role ${role === 'admin' ? 'active' : ''}`}
                onClick={() => pickRole('admin')}
              >
                HQ Admin
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={role === 'analyst'}
                className={`login-role ${role === 'analyst' ? 'active' : ''}`}
                onClick={() => pickRole('analyst')}
              >
                Forensic Analyst
              </button>
              <span className={`login-role-glider ${role}`} aria-hidden="true" />
            </div>

            <form onSubmit={handleSubmit} className="login-form" autoComplete="on" noValidate>
              <label className="field-label" htmlFor="login-user">
                Username
              </label>
              <input
                id="login-user"
                className="input login-input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={64}
                required
              />

              <label className="field-label" htmlFor="login-pass">
                Password
              </label>
              <div className="login-pass-wrap">
                <input
                  id="login-pass"
                  className="input login-input"
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyUp={(e) => setCapsOn(Boolean(e.getModifierState?.('CapsLock')))}
                  autoComplete="current-password"
                  autoCapitalize="off"
                  spellCheck={false}
                  maxLength={256}
                  placeholder={mock ? 'Optional in demo mode' : '••••••••••'}
                  required={!mock}
                />
                <button
                  type="button"
                  className="login-eye"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                >
                  {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {capsOn && (
                <p className="login-caps">
                  <AlertTriangle size={13} /> Caps Lock is on
                </p>
              )}

              {error && (
                <p className={`login-error ${error.tone}`} role="alert">
                  <AlertTriangle size={14} /> {error.text}
                </p>
              )}

              <button
                type="submit"
                className="btn btn-primary btn-lg btn-block login-submit magnetic"
                disabled={busy || locked || !username.trim() || (!mock && !password)}
              >
                {locked ? (
                  <>
                    <Lock size={16} /> Locked · {lockLeft}s
                  </>
                ) : busy ? (
                  <>
                    <span className="login-spinner" aria-hidden="true" /> Verifying…
                  </>
                ) : (
                  <>
                    Continue <ArrowRight size={17} />
                  </>
                )}
              </button>
            </form>

            <div className="login-divider">
              <span>or continue with a card</span>
            </div>

            <div className="login-alt">
              <Link to="/trustee" className="btn btn-block login-alt-btn">
                <UserCheck size={16} /> Trustee card
              </Link>
              <Link to="/center/401" className="btn btn-block login-alt-btn">
                <Monitor size={16} /> Exam center
              </Link>
            </div>

            <p className="login-fineprint">
              Session-scoped token · auto sign-out after 15 min idle
            </p>
          </section>

          <Link to="/center/401" className="login-side login-side-right prox" aria-label="Open Exam Center PWA">
            <span className="side-icon">
              <Monitor size={18} />
            </span>
            <strong>Exam Center</strong>
            <span className="side-sub">Offline unlock by QR, SMS or voice</span>
            <span className="side-code" aria-hidden="true">
              <i>8Q2</i>
              <i>F0R</i>
              <i>K7M</i>
              <i>···</i>
            </span>
            <span className="side-field" aria-hidden="true">Paste release token</span>
            <span className="side-cta">
              Open <ArrowRight size={14} />
            </span>
          </Link>
        </div>

        <h3 className="login-features-title">Every safeguard, built in.</h3>
        <ul className="login-features">
          {FEATURES.map(({ icon: Icon, label }) => (
            <li key={label} className="login-feature prox">
              <span className="feature-orb">
                <Icon size={18} />
              </span>
              <span>{label}</span>
            </li>
          ))}
        </ul>

        <footer className="login-footer">
          <span>Release gate: server clock (policy gate)</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="login-mock"
              onClick={() => setTunnelOpen((v) => !v)}
              aria-expanded={tunnelOpen}
            >
              {tunnelUrl ? 'Live Tunnel Linked' : 'Backend Tunnel'}
            </button>
            <button type="button" className="login-mock" onClick={toggleMock} aria-pressed={mock} disabled={tunnelBusy}>
              {tunnelBusy ? 'Checking…' : mock ? 'Interactive Demo: ON' : 'Live API'}
            </button>
          </div>
        </footer>
        {tunnelOpen && (
          <form
            onSubmit={handleConnectTunnel}
            style={{
              marginTop: 12,
              display: 'flex',
              flexWrap: 'wrap',
              gap: 8,
              alignItems: 'center',
              justifyContent: 'center',
              maxWidth: 520,
              marginInline: 'auto',
            }}
          >
            <input
              type="url"
              className="input login-input"
              style={{ flex: '1 1 280px', marginBottom: 0 }}
              placeholder="https://xxxx.trycloudflare.com"
              value={tunnelUrl}
              onChange={(e) => setTunnelUrl(e.target.value)}
            />
            <button type="submit" className="btn btn-sm btn-primary" disabled={tunnelBusy}>
              {tunnelBusy ? 'Connecting…' : 'Connect Live'}
            </button>
            {tunnelUrl && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={tunnelBusy}
                onClick={() => {
                  setBackendUrl('');
                  setTunnelUrl('');
                  switchToDemoMode();
                  setTunnelOpen(false);
                }}
              >
                Clear
              </button>
            )}
          </form>
        )}
      </main>
    </div>
  );
}
