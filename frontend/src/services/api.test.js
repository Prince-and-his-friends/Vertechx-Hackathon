import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

// Minimal sessionStorage polyfill for Node test environment
const store = new Map();
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

const api = await import('./api.js');

test('parseApiError extracts structured detail code, message, and extra fields', () => {
  const err = api.parseApiError(409, {
    detail: {
      error: 'TAMPER_DETECTED',
      message: 'Merkle gate failed',
      bad_indices: [6],
      bad_leaves: [{ center: 7, version: 1 }],
    },
  });
  expect(err instanceof api.ApiError).toBe(true);
  expect(err.code).toBe('TAMPER_DETECTED');
  expect(err.status).toBe(409);
  expect(err.extra.bad_leaves).toEqual([{ center: 7, version: 1 }]);

  const t0Err = api.parseApiError(409, {
    detail: {
      error: 'RELEASE_NOT_BEFORE_T0',
      message: 'Too early',
      t0: 1796880000,
      server_time: 1796879900,
    },
  });
  expect(t0Err.code).toBe('RELEASE_NOT_BEFORE_T0');
  expect(t0Err.extra.t0).toBe(1796880000);

  const strErr = api.parseApiError(500, { detail: 'Internal error' });
  expect(strErr.code).toBe('HTTP_500');
  expect(strErr.message).toBe('Internal error');
});

test('mock mode status, quorum, v2 switch, release codes, forensics gate, and tamper flow match shared/schemas.py', async () => {
  api.setMockModePreference(true);
  expect(api.isMockMode()).toBe(true);

  const session = await api.login('admin', 'demo');
  expect(session.role).toBe('admin');
  expect(api.getAuthSession().token).toBe(session.token);

  const reset = await api.resetSystem('hard');
  expect(reset.state).toBe('MERKLE_ANCHORED');

  const initialStatus = await api.getStatus();
  expect(initialStatus.epoch).toBe(reset.epoch);
  expect(initialStatus.threshold).toBe(3);
  expect(initialStatus.tokens_ready).toBe(false);
  expect(initialStatus.active_version).toBe(1);

  // Emergency v2 switch before release
  await api.submitCompromiseSwitch(reset.epoch, { id: 'trustee:1', seed: 'k1' });
  await api.submitCompromiseSwitch(reset.epoch, { id: 'trustee:2', seed: 'k2' });
  const sw = await api.submitCompromiseSwitch(reset.epoch, { id: 'trustee:3', seed: 'k3' });
  expect(sw.switched).toBe(true);
  expect(sw.active_version).toBe(2);

  // 3-of-5 release quorum + duplicate rejection
  await api.submitQuorumShare(reset.epoch, 'release', 's1', { id: 'trustee:1', seed: 'k1' });
  await expect(
    api.submitQuorumShare(reset.epoch, 'release', 's1', { id: 'trustee:1', seed: 'k1' }),
  ).rejects.toMatchObject({ code: 'DUPLICATE', status: 409 });

  await api.submitQuorumShare(reset.epoch, 'release', 's2', { id: 'trustee:2', seed: 'k2' });
  const armed = await api.submitQuorumShare(reset.epoch, 'release', 's3', { id: 'trustee:3', seed: 'k3' });
  expect(armed.result).toBe('armed');

  // Release codes unavailable before T0, available once T0 passes
  await expect(api.getReleaseCodes(reset.epoch, 401)).rejects.toMatchObject({ code: 'NOT_RELEASED' });
  api.mockDebugFastForwardT0();
  const openStatus = await api.getStatus();
  expect(openStatus.state).toBe('RELEASE_OPEN');
  expect(openStatus.tokens_ready).toBe(true);

  const codes = await api.getReleaseCodes(reset.epoch, 401);
  expect(codes.bytes).toBe(116);
  expect(codes.chars).toBe(155);
  expect(codes.voice_chars).toBe(36);
  expect(codes.version).toBe(2);
  expect(codes.sms.startsWith('GP1 ')).toBe(true);

  // v2 switch refused after release opens
  await expect(
    api.submitCompromiseSwitch(reset.epoch, { id: 'trustee:4', seed: 'k4' }),
  ).rejects.toMatchObject({ code: 'WRONG_STATE', status: 409 });

  // Forensics blocked while archive is closed
  await expect(api.analyzeLeak({ preset: 'clean' })).rejects.toMatchObject({
    code: 'ARCHIVE_CLOSED',
    status: 409,
  });

  // Open archive with 3 shares, verify all Prince preset IDs, then test tamper alert
  await api.submitQuorumShare(reset.epoch, 'archive', 'a1', { id: 'trustee:1', seed: 'k1' });
  await api.submitQuorumShare(reset.epoch, 'archive', 'a2', { id: 'trustee:2', seed: 'k2' });
  const arch = await api.submitQuorumShare(reset.epoch, 'archive', 'a3', { id: 'trustee:3', seed: 'k3' });
  expect(arch.result).toBe('archive_open');

  const presets = await api.getForensicsPresets();
  expect(presets.slice(0, 4).map((p) => p.id)).toEqual(['clean', 'altered', 'collusion_2', 'fabricated']);

  const report = await api.analyzeLeak({ preset: 'collusion_2' });
  expect(report.verdict).toBe('MIXED_SOURCES');
  expect(report.disclaimer).toBe('A result names a paper copy, never a guilty person.');

  const fab = await api.analyzeLeak({ preset: 'fabricated' });
  expect(fab.verdict).toBe('LIKELY_FABRICATED');

  const setterLeak = await api.analyzeLeak({ preset: 'setter_side' });
  expect(setterLeak.verdict).toBe('SETTER_SIDE_LEAK');
  expect(setterLeak.setter_flag.raised).toBe(true);

  const excerpt = await api.analyzeLeak({ preset: 'excerpt_3' });
  expect(excerpt.verdict).toBe('INCONCLUSIVE');

  await api.setTamperMode('paper_questions');
  await expect(api.analyzeLeak({ preset: 'clean' })).rejects.toMatchObject({
    code: 'TAMPER_DETECTED',
  });
  await api.setTamperMode('off');

  const closedArch = await api.closeArchive();
  expect(closedArch.archive_open).toBe(false);
});

test('fairness, anchor, merkle 10-hash proof, close-exam, and audit verify match shared/schemas.py', async () => {
  api.setMockModePreference(true);
  await api.login('admin', 'demo');

  const fairness = await api.getFairness();
  expect(fairness.constraints.papers).toBe(1000);
  expect(fairness.constraints.max_per_setter_seen <= 6).toBe(true);

  const savedRef = await api.saveAnchorRef('https://gist.github.com/example/verify');
  expect(savedRef.external_ref).toBe('https://gist.github.com/example/verify');

  const anchor = await api.getAnchor();
  expect(anchor.external_ref).toBe('https://gist.github.com/example/verify');
  expect(anchor.sign_fpr).toBeTruthy();
  expect(anchor.audit_fpr).toBeTruthy();

  const proof = await api.getMerkleProof(1, 1);
  expect(proof.proof.length).toBe(10);
  expect(proof.ok).toBe(true);

  const closed = await api.closeExam();
  expect(closed.state).toBe('EXAM_CLOSED');
  expect(closed.chain_head).toBeTruthy();

  const auditDone = await api.markAuditDone();
  expect(auditDone.state).toBe('AUDIT_DONE');

  const log = await api.getAuditLog(200);
  expect(log.entries.length).toBeGreaterThan(0);

  const audit = await api.verifyAuditChain();
  expect(audit.ok).toBe(true);
  expect(typeof audit.checkpoints_ok).toBe('boolean');
  expect(audit.checkpoints_ok).toBe(true);
});

test('health, soft reset preserves t0, P2 timelock demo, and snapshot JSON match contract', async () => {
  api.setMockModePreference(true);
  const h = await api.health();
  expect(h.status).toBe('ok');

  const before = await api.getStatus();
  const soft = await api.resetSystem('soft');
  expect(soft.state).toBe('MERKLE_ANCHORED');
  expect(soft.t0).toBe(before.t0);

  // P2 timelock endpoints
  const demo = await api.createTimelockDemo('ASTRA-CHECK');
  expect(demo.id).toBeTruthy();
  const poll = await api.getTimelockDemo(demo.id);
  expect(['locked', 'open']).toContain(poll.status);
  const beacon = await api.submitBeacon(demo.round, 'deadbeef');
  expect(beacon.ok).toBe(true);

  // Static snapshots match required HQ, Forensics, and Audit fields
  const snapDir = resolve(process.cwd(), 'public', 'snapshot');
  const snap = JSON.parse(readFileSync(resolve(snapDir, 'hq.json'), 'utf-8'));
  expect(snap.status.threshold).toBe(3);
  expect(snap.fairness.constraints.papers).toBe(1000);
  expect(snap.anchor.sign_fpr).toBeTruthy();
  expect(snap.codes.bytes).toBe(116);
  expect(snap.codes.chars).toBe(155);
  expect(snap.codes.voice_chars).toBe(36);

  const fSnap = JSON.parse(readFileSync(resolve(snapDir, 'forensics.json'), 'utf-8'));
  expect(fSnap.status.archive_open).toBe(true);
  expect(fSnap.report.verdict).toBe('MIXED_SOURCES');
  expect(fSnap.report.disclaimer).toBe('A result names a paper copy, never a guilty person.');

  const aSnap = JSON.parse(readFileSync(resolve(snapDir, 'audit.json'), 'utf-8'));
  expect(aSnap.proof.proof.length).toBe(10);
  expect(aSnap.verify.ok).toBe(true);
  expect(typeof aSnap.verify.checkpoints_ok).toBe('boolean');
});

test('auth session storage clears expired tokens and supports logout', () => {
  api.clearAuthSession();
  expect(api.getAuthSession().token).toBe(null);

  api.setAuthSession({
    token: 'expired-tok',
    role: 'admin',
    expires: Math.floor(Date.now() / 1000) - 60,
  });
  expect(api.getAuthSession().token).toBe(null);

  api.setAuthSession({
    token: 'live-tok',
    role: 'analyst',
    expires: Math.floor(Date.now() / 1000) + 3600,
  });
  expect(api.getAuthSession()).toMatchObject({ token: 'live-tok', role: 'analyst' });

  api.clearAuthSession();
  expect(api.getAuthSession().token).toBe(null);
});

test('auto-fallback triggers on 503 BACKEND_OFFLINE while real 401 errors are preserved', async () => {
  const originalFetch = globalThis.fetch;
  try {
    api.setMockModePreference(false);
    expect(api.isMockMode()).toBe(false);

    // 401 business error must NOT trigger offline demo fallback
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: { error: 'NOT_AUTHENTICATED', message: 'Bad pass' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    await expect(api.login('admin', 'wrong')).rejects.toMatchObject({ code: 'NOT_AUTHENTICATED' });
    expect(api.isMockMode()).toBe(false);

    // 503 BACKEND_OFFLINE triggers automatic fallback to Interactive Demo mode
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: { error: 'BACKEND_OFFLINE', message: 'Tunnel offline' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    const status = await api.getStatus();
    expect(status.threshold).toBe(3);
    expect(api.isMockMode()).toBe(true);
    expect(api.getDemoReason()).toBe('offline');
    expect(api.getFallbackNotice()).toContain('Interactive Demo');
  } finally {
    globalThis.fetch = originalFetch;
    api.setMockModePreference(true);
    api.clearFallbackNotice();
  }
});

test('deterministic offline baseline provides 40 setters (90,000 assignments), 1,000 papers validated, 3,000 difficulty items, and 499,500 pairs', async () => {
  api.setMockModePreference(true);
  const dash = await api.getAnalyticsDashboard();
  expect(dash.fairness.validation.papers_validated).toBe(1000);
  expect(dash.fairness.validation.papers_passing).toBe(1000);
  expect(dash.fairness.validation.papers_failing).toBe(0);
  expect(dash.fairness.sensitivity.mode).toBe('MONTE_CARLO_SIMULATION');
  expect(dash.fairness.setter_exposure.all.length).toBe(40);
  const sum = dash.fairness.setter_exposure.all.reduce((a, s) => a + s.total_contributions, 0);
  expect(sum).toBe(90000);
  expect(dash.difficulty.metrics.total_questions).toBe(3000);
  expect(dash.difficulty.points.length).toBe(3000);
  expect(dash.similarity.unique_pairs_evaluated).toBe(499500);

  const single = await api.getSinglePaperSimilarity(1, 1);
  expect(single.available).toBe(true);
  expect(single.peers_compared).toBe(999);
});

test('manual demo toggle, tunnel URL validation, and connectLiveBackend behavior', async () => {
  const originalFetch = globalThis.fetch;
  try {
    expect(() => api.setBackendUrl('http://insecure.trycloudflare.com')).toThrow();
    expect(() => api.setBackendUrl('https://ok.trycloudflare.com/?x=1')).toThrow();

    api.switchToDemoMode();
    expect(api.isMockMode()).toBe(true);
    expect(api.getDemoReason()).toBe('manual');

    // Connecting when server returns 503 keeps demo mode active cleanly
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: { error: 'BACKEND_OFFLINE', message: 'Offline' } }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    const failRes = await api.connectLiveBackend();
    expect(failRes.ok).toBe(false);
    expect(api.isMockMode()).toBe(true);

    // Connecting when server returns 200 ok switches cleanly back to live mode
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    const okRes = await api.connectLiveBackend();
    expect(okRes.ok).toBe(true);
    expect(api.isMockMode()).toBe(false);
  } finally {
    globalThis.fetch = originalFetch;
    api.setMockModePreference(true);
    api.clearFallbackNotice();
  }
});

test('deterministic offline baseline provides 40 setters (90,000 assignments), 1,000 papers validated, 3,000 difficulty items, and 499,500 pairs', async () => {
  api.setMockModePreference(true);
  const dash = await api.getAnalyticsDashboard();
  expect(dash.fairness.validation.papers_validated).toBe(1000);
  expect(dash.fairness.validation.papers_passing).toBe(1000);
  expect(dash.fairness.validation.papers_failing).toBe(0);
  expect(dash.fairness.sensitivity.mode).toBe('MONTE_CARLO_SIMULATION');
  expect(dash.fairness.setter_exposure.all.length).toBe(40);
  const sum = dash.fairness.setter_exposure.all.reduce((a, s) => a + s.total_contributions, 0);
  expect(sum).toBe(90000);
  expect(dash.difficulty.metrics.total_questions).toBe(3000);
  expect(dash.difficulty.points.length).toBe(3000);
  expect(dash.similarity.unique_pairs_evaluated).toBe(499500);

  const single = await api.getSinglePaperSimilarity(1, 1);
  expect(single.available).toBe(true);
  expect(single.peers_compared).toBe(999);
});
