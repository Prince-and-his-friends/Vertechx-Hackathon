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
  expect(qHtml).toContain('Armed');

  const bHtml = renderToStaticMarkup(<ByteMeter bytes={116} limit={200} chars={155} />);
  expect(bHtml).toContain('116 / 200 B');
  expect(bHtml).toContain('155 chars');

  const pHtml = renderToStaticMarkup(<StatePipeline currentState="MERKLE_ANCHORED" />);
  expect(pHtml).toContain('MERKLE_ANCHORED');
  expect(pHtml).toContain('AUDIT_DONE');

  const setterAll = Array.from({ length: 40 }, (_, i) => ({
    setter: i + 1,
    group: i < 20 ? 'A' : 'B',
    bank_questions: 75,
    v1_contributions: i < 20 ? 2250 : 0,
    v2_contributions: i >= 20 ? 2250 : 0,
    total_contributions: 2250,
    v1_papers: i < 20 ? 450 : 0,
    v2_papers: i >= 20 ? 450 : 0,
    papers_represented_in: 450,
    v1_max_in_paper: i < 20 ? 6 : 0,
    v2_max_in_paper: i >= 20 ? 6 : 0,
    max_in_any_paper: 6,
    status: 'OK',
  }));

  const fHtml = renderToStaticMarkup(
    <FairnessCharts
      activeVersion={1}
      fairness={{
        epoch: 1,
        versions: {
          '1': { theta: { '-1': { min: 26.58, max: 27.06, spread: 0.48 }, '0': { min: 45.02, max: 45.49, spread: 0.47 }, '1': { min: 63.36, max: 63.84, spread: 0.48 } } },
          '2': { theta: { '-1': { min: 26.03, max: 26.51, spread: 0.47 }, '0': { min: 44.33, max: 44.80, spread: 0.47 }, '1': { min: 62.78, max: 63.25, spread: 0.48 } } },
        },
        validation: {
          papers_validated: 1000,
          papers_passing: 1000,
          papers_failing: 0,
          max_observed_spread: 0.48,
          avg_observed_spread: 0.47,
        },
        setter_exposure: {
          '1': setterAll.slice(0, 20).map((s) => ({ setter: s.setter, max_in_any_paper: s.v1_max_in_paper })),
          '2': setterAll.slice(20).map((s) => ({ setter: s.setter, max_in_any_paper: s.v2_max_in_paper })),
          all: setterAll,
        },
        setter_summary: {
          total_setters: 40,
          contributing_setters: 40,
          bank_questions_total: 3000,
          total_assignments: 90000,
          min_contributions: 2250,
          max_contributions: 2250,
          max_in_any_paper: 6,
          zero_contribution_setters: [],
        },
        sensitivity: { worst: { '-1': 3.9, '0': 4.31, '1': 4.03 }, runs: 20, mode: 'MONTE_CARLO_SIMULATION' },
      }}
      difficulty={{
        available: true,
        calibration: { formula: 'C_cal = 1.0 + 0.5 * (d_system - 1.0)', cutoff_easy_max: 1.81, cutoff_medium_max: 2.34 },
        metrics: {
          total_questions: 3000,
          agreement_rate: 85.53,
          mae: 0.36,
          rmse: 0.44,
          pearson_r: 0.86,
          spearman_rho: 0.88,
          matching_count: 2566,
          mismatching_count: 434,
          manual_review_count: 235,
          distribution: { teacher: { easy: 1000, medium: 1340, hard: 660 }, computed: { easy: 1000, medium: 1340, hard: 660 } },
        },
        grid: { teacher_labels: ['Easy (1)', 'Medium (2)', 'Hard (3)'], bin_labels: ['1.0-1.25'], counts: [[1], [1], [1]], flagged: [[0], [0], [0]] },
        points: [[1, 1, 1, 2.0, 2.0, 1.5, 1, 0.5, 0, 0]],
        discrepancies: [{ q_id: 1, setter: 1, teacher_rating: 1, teacher_label: 'Easy', computed_score: 4.5, calibrated_score: 2.75, difference: 1.75, requires_review: true, status: 'MANUAL_REVIEW' }],
        flagged_total: 235,
        topics: ['Network Security'],
      }}
      similarity={{
        available: true,
        status: 'COMPLETE',
        papers_compared: 1000,
        unique_pairs_evaluated: 499500,
        expected_pairs: 499500,
        threshold_pct: 25,
        avg_jaccard_pct: 1.5,
        median_jaccard_pct: 0,
        max_jaccard_pct: 11.11,
        min_jaccard_pct: 0,
        avg_overlap_pct: 2.9,
        median_overlap_pct: 0,
        max_overlap_pct: 20,
        min_overlap_pct: 0,
        pairs_exceeding_threshold: 0,
        pct_below_threshold: 100,
        matrix_blocks: [{ bi: 0, bj: 0, range_a: '#1-20', range_b: '#1-20', max_overlap: 20, mean_overlap: 5.8, max_jaccard: 11.1, pair_count: 190 }],
        top_20_pairs: [{ paper_a: 'C001-v1', paper_b: 'C002-v1', shared_questions: 18, jaccard_pct: 11.11, overlap_pct: 20 }],
        shared_histogram: [{ shared: 0, count: 250000 }],
        security_note: 'Low question overlap alone does not guarantee post-release leak immunity.',
      }}
    />,
  );
  expect(fHtml).toContain('Difficulty Balance (3D)');
  expect(fHtml).toContain('Monte Carlo Sim: 4.31 (20 runs)');
  expect(fHtml).toContain('Teacher vs Computational Difficulty (3D)');
  expect(fHtml).toContain('Setter Exposure (40 Setters');
  expect(fHtml).toContain('Setter 40');
  expect(fHtml).toContain('90,000');
  expect(fHtml).toContain('Pairwise Paper Similarity (3D)');
  expect(fHtml).toContain('499,500');
  // Without WebGL (server render) the 3D charts fall back to flat HTML columns.
  expect(fHtml).toContain('bars-flat');

  const hHtml = renderToStaticMarkup(<HashText value="0123456789abcdef0123456789abcdef" />);
  expect(hHtml).toContain('01234567');

  const cHtml = renderToStaticMarkup(<Countdown t0={1796880200} serverTime={1796880000} />);
  expect(cHtml).toContain('Release in 03:20');

  const t0ErrHtml = renderToStaticMarkup(
    <ErrorBanner error={new ApiError('RELEASE_NOT_BEFORE_T0', 'Too early', { t0: 1796880000 })} />,
  );
  expect(t0ErrHtml).toContain('Quorum met. Release opens at');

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
  expect(wrongStateHtml).toContain('Release open');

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
  expect(shellHtml).toContain('SealVault');
  expect(shellHtml).toContain('VertechX 14');
});

test('All four Sanmay pages and App router render without runtime errors', () => {
  const hqHtml = renderToStaticMarkup(
    <MemoryRouter initialEntries={['/hq']}>
      <HQDashboard />
    </MemoryRouter>,
  );
  expect(hqHtml).toContain('HQ Mission Control');
  expect(hqHtml).toContain('SealVault');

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
  expect(forensicsHtml).toContain('Tamper Integrity Simulation');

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
