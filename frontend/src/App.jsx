// Owner: Sanmay (route table created at C0). Keep the /center/:id route exactly as is.
import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'

const HQDashboard = lazy(() => import('./pages/HQDashboard.jsx'))
const TrusteePortal = lazy(() => import('./pages/TrusteePortal.jsx'))
const ForensicsLab = lazy(() => import('./pages/ForensicsLab.jsx'))
const AuditMerkleView = lazy(() => import('./pages/AuditMerkleView.jsx'))
const CenterPWA = lazy(() => import('./pages/CenterPWA.jsx'))

export default function App() {
  return (
    <Suspense fallback={<div className="p-6">Loading…</div>}>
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
  )
}
