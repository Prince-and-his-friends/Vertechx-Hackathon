import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import './lib/perf.js';
import './styles/components.css';
import { GlassCard } from './components/GlassCard.jsx';
import { Skeleton } from './components/Skeleton.jsx';
import { AmbientLayer } from './components/space/AmbientLayer.jsx';
import { RequireAuth } from './components/RequireAuth.jsx';

const HQDashboard = lazy(() => import('./pages/HQDashboard.jsx'));
const TrusteePortal = lazy(() => import('./pages/TrusteePortal.jsx'));
const ForensicsLab = lazy(() => import('./pages/ForensicsLab.jsx'));
const AuditMerkleView = lazy(() => import('./pages/AuditMerkleView.jsx'));
const CenterPWA = lazy(() => import('./pages/CenterPWA.jsx'));
const LoginPage = lazy(() => import('./pages/LoginPage.jsx'));

function RouteFallback() {
  return (
    <div style={{ maxWidth: 960, margin: '48px auto', padding: '0 16px' }}>
      <GlassCard title="Loading SealVault module…">
        <Skeleton lines={4} height={20} />
      </GlassCard>
    </div>
  );
}

export default function App() {
  return (
    <>
      <AmbientLayer />
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<Navigate to="/login" replace />} />
          <Route path="/login" element={<LoginPage />} />
          {/* Mission-control views: nothing mounts or fetches until a valid session exists */}
          <Route path="/hq" element={<RequireAuth roles={['admin']}><HQDashboard /></RequireAuth>} />
          <Route path="/forensics" element={<RequireAuth roles={['analyst', 'admin']}><ForensicsLab /></RequireAuth>} />
          <Route path="/audit" element={<RequireAuth roles={['analyst', 'admin']}><AuditMerkleView /></RequireAuth>} />
          {/* Trustees and exam centers authenticate with their own Ed25519 / center cards */}
          <Route path="/trustee" element={<TrusteePortal />} />
          <Route path="/center/:id" element={<CenterPWA />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}
