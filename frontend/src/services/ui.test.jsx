import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { expect, test } from 'vitest';
import App from '../App.jsx';
import { AuthGate } from '../components/AuthGate.jsx';
import { ByteMeter } from '../components/ByteMeter.jsx';
import { Countdown } from '../components/Countdown.jsx';
import { ErrorBanner } from '../components/ErrorBanner.jsx';
import FairnessCharts from '../components/FairnessCharts.jsx';
import { GlassCard } from '../components/GlassCard.jsx';
import { HashText } from '../components/HashText.jsx';
import { Modal } from '../components/Modal.jsx';
import { NavShell } from '../components/NavShell.jsx';
import { QuorumMeter } from '../components/QuorumMeter.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { StatePipeline } from '../components/StatePipeline.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import AuditMerkleView from '../pages/AuditMerkleView.jsx';
import ForensicsLab from '../pages/ForensicsLab.jsx';
import HQDashboard from '../pages/HQDashboard.jsx';
import TrusteePortal from '../pages/TrusteePortal.jsx';
import { ApiError } from './api.js';

// Minimal browser globals for Node SSR render verification
const store = new Map();
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

test('HUD components render cleanly with expected labels and states', () => {
  const qHtml = renderToStaticMarkup(<QuorumMeter label="Release Quorum" count={3} threshold={3} />);
  expect(qHtml).toContain('3/3');
  expect(qHtml).toContain('ARMED');

  const bHtml = renderToStaticMarkup(<ByteMeter bytes={116} limit={200} chars={155} />);
  expect(bHtml).toContain('116 / 200 B');
  expect(bHtml).toContain('155 chars');

  const pHtml = renderToStaticMarkup(<StatePipeline currentState="MERKLE_ANCHORED" />);
  expect(pHtml).toContain('MERKLE_ANCHORED');
  expect(pHtml).toContain('AUDIT_DONE');

  const fHtml = renderToStaticMarkup(
    <FairnessCharts
      activeVersion={1}
      fairness={{
        versions: {
          '1': { theta: { '-1': { min: 27.9, max: 28.28, spread: 0.38 }, '0': { min: 45.1, max: 45.49, spread: 0.39 }, '1': { min: 66.2, max: 66.61, spread: 0.41 } } },
          '2': { theta: { '-1': { min: 28.0, max: 28.42, spread: 0.42 }, '0': { min: 45.05, max: 45.47, spread: 0.42 }, '1': { min: 66.1, max: 66.54, spread: 0.44 } } },
        },
        setter_exposure: { '1': [{ setter: 1, max_in_any_paper: 5 }], '2': [{ setter: 21, max_in_any_paper: 6 }] },
        sensitivity: { worst: { '-1': 0.43, '0': 0.45, '1': 0.47 }, runs: 20 },
      }}
    />,
  );
  expect(fHtml).toContain('IRT Difficulty Balance');
  expect(fHtml).toContain('Max Spread: 0.44');
  expect(fHtml).toContain('Sensitivity: 0.47 (20 runs)');
  expect(fHtml).toContain('Setter Exposure (v1)');

  const hHtml = renderToStaticMarkup(<HashText value="0123456789abcdef0123456789abcdef" />);
  expect(hHtml).toContain('01234567');

  const cHtml = renderToStaticMarkup(<Countdown t0={1796880200} serverTime={1796880000} />);
  expect(cHtml).toContain('T-03:20');

  const t0ErrHtml = renderToStaticMarkup(
    <ErrorBanner error={new ApiError('RELEASE_NOT_BEFORE_T0', 'Too early', { t0: 1796880000 })} />,
  );
  expect(t0ErrHtml).toContain('Quorum met. Release opens at T0');

  const tamperHtml = renderToStaticMarkup(
    <ErrorBanner
      error={new ApiError('TAMPER_DETECTED', 'Failed', { bad_leaves: [{ center: 7, version: 1 }] })}
    />,
  );
  expect(tamperHtml).toContain('tamper-alert-shell');
  expect(tamperHtml).toContain('Center 7 v1');

  const badShareHtml = renderToStaticMarkup(<ErrorBanner error={new ApiError('BAD_SHARE', 'Bad')} />);
  expect(badShareHtml).toContain('all pending shares were cleared');

  const dupHtml = renderToStaticMarkup(<ErrorBanner error={new ApiError('DUPLICATE', 'Dup')} />);
  expect(dupHtml).toContain('already submitted a share');

  const archHtml = renderToStaticMarkup(<ErrorBanner error={new ApiError('ARCHIVE_CLOSED', 'Closed')} />);
  expect(archHtml).toContain('3 of 5 archive shares');

  const wrongStateHtml = renderToStaticMarkup(
    <ErrorBanner error={new ApiError('WRONG_STATE', 'Locked', { state: 'RELEASE_OPEN' })} />,
  );
  expect(wrongStateHtml).toContain('RELEASE_OPEN');

  const authGateHtml = renderToStaticMarkup(<AuthGate requiredRole="admin" />);
  expect(authGateHtml).toContain('Admin Authentication');

  const modalHtml = renderToStaticMarkup(
    <Modal open title="Confirm Reset" onClose={() => {}}>
      <p>Reset check</p>
    </Modal>,
  );
  expect(modalHtml).toContain('Confirm Reset');
  expect(modalHtml).toContain('Reset check');

  const shellHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/hq']}>
      <NavShell rightMeta={<StatusBadge label="LIVE" tone="green" pulse />}>
        <GlassCard title="Card">
          <Skeleton lines={2} />
        </GlassCard>
      </NavShell>
    </MemoryRouter>,
  );
  expect(shellHtml).toContain('GHOST PAPER');
  expect(shellHtml).toContain('VertechX 14');
});

test('All four Sanmay pages and App router render without runtime errors', () => {
  const hqHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/hq']}>
      <HQDashboard />
    </MemoryRouter>,
  );
  expect(hqHtml).toContain('HQ Mission Control');
  expect(hqHtml).toContain('GHOST PAPER');

  const trusteeHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/trustee']}>
      <TrusteePortal />
    </MemoryRouter>,
  );
  expect(trusteeHtml).toContain('1. Trustee Card');
  expect(trusteeHtml).toContain('Approve Release');

  const forensicsHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/forensics']}>
      <ForensicsLab />
    </MemoryRouter>,
  );
  expect(forensicsHtml).toContain('A result names a paper copy, never a guilty person.');
  expect(forensicsHtml).toContain('Tamper Framing Demo');

  const auditHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/audit']}>
      <AuditMerkleView />
    </MemoryRouter>,
  );
  expect(auditHtml).toContain('10-Level Merkle Proof Visualizer');
  expect(auditHtml).toContain('Verify chain');

  const appHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/hq']}>
      <App />
    </MemoryRouter>,
  );
  expect(appHtml.length).toBeGreaterThan(0);
});
