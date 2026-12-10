import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import './styles/components.css';
import { GlassCard } from './components/GlassCard.jsx';
import { Skeleton } from './components/Skeleton.jsx';
import { AmbientLayer } from './components/space/AmbientLayer.jsx';

const HQDashboard = lazy(() => import('./pages/HQDashboard.jsx'));
const TrusteePortal = lazy(() => import('./pages/TrusteePortal.jsx'));
const ForensicsLab = lazy(() => import('./pages/ForensicsLab.jsx'));
const AuditMerkleView = lazy(() => import('./pages/AuditMerkleView.jsx'));
const CenterPWA = lazy(() => import('./pages/CenterPWA.jsx'));

function RouteFallback() {
  return (
    <div style={{ maxWidth: 960, margin: '48px auto', padding: '0 16px' }}>
      <GlassCard title="Loading Ghost Paper module…">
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
          <Route path="/" element={<Navigate to="/hq" replace />} />
          <Route path="/hq" element={<HQDashboard />} />
          <Route path="/trustee" element={<TrusteePortal />} />
          <Route path="/forensics" element={<ForensicsLab />} />
          <Route path="/audit" element={<AuditMerkleView />} />
          <Route path="/center/:id" element={<CenterPWA />} />
          <Route path="*" element={<Navigate to="/hq" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}
