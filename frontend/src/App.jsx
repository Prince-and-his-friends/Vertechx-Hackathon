import { Component, lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import './styles/components.css';
import { RequireAuth } from './components/RequireAuth.jsx';
import {
  clearAuthSession,
  isMockMode,
  setMockModePreference,
} from './services/api.js';

const HQDashboard = lazy(() => import('./pages/HQDashboard.jsx'));
const TrusteePortal = lazy(() => import('./pages/TrusteePortal.jsx'));
const ForensicsLab = lazy(() => import('./pages/ForensicsLab.jsx'));
const AuditMerkleView = lazy(() => import('./pages/AuditMerkleView.jsx'));
const CenterPWA = lazy(() => import('./pages/CenterPWA.jsx'));
const LoginPage = lazy(() => import('./pages/LoginPage.jsx'));

/**
 * Demo data is switched with ?mock=1 / ?mock=0 (kept out of the UI). Switching modes
 * always ends the session so a demo token never reaches the live API.
 */
function applyModeParam() {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const value = url.searchParams.get('mock');
  if (value !== '1' && value !== '0') return;
  const wanted = value === '1';
  if (isMockMode() !== wanted) clearAuthSession();
  setMockModePreference(wanted);
  url.searchParams.delete('mock');
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}
applyModeParam();

function DemoDataBar() {
  if (!isMockMode()) return null;
  return (
    <div className="demo-bar" role="status">
      <span>Demo data. Nothing on this screen is live.</span>
      <button
        type="button"
        onClick={() => {
          clearAuthSession();
          setMockModePreference(false);
          window.location.assign('/login');
        }}
      >
        Use live data
      </button>
    </div>
  );
}

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('GHOST PAPER view crashed', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="error-screen" role="alert">
        <h1 className="page-title">Something went wrong</h1>
        <p>This screen hit an unexpected error. Nothing was submitted. Reload to try again.</p>
        <div className="row-wrap">
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
          <a className="btn btn-ghost" href="/login">
            Back to sign in
          </a>
        </div>
      </div>
    );
  }
}

function RouteFallback() {
  return (
    <div className="route-fallback" role="status">
      Loading…
    </div>
  );
}

export default function App() {
  return (
    <>
      <DemoDataBar />
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<Navigate to="/login" replace />} />
            <Route path="/login" element={<LoginPage />} />
            {/* Staff views: nothing mounts or fetches until a valid session exists */}
            <Route path="/hq" element={<RequireAuth roles={['admin']}><HQDashboard /></RequireAuth>} />
            <Route path="/forensics" element={<RequireAuth roles={['analyst', 'admin']}><ForensicsLab /></RequireAuth>} />
            <Route path="/audit" element={<RequireAuth roles={['analyst', 'admin']}><AuditMerkleView /></RequireAuth>} />
            {/* Trustees and exam centers authenticate every action with their own signed cards */}
            <Route path="/trustee" element={<TrusteePortal />} />
            <Route path="/center/:id" element={<CenterPWA />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </>
  );
}
