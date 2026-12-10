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

  const strErr = api.parseApiError(500, { detail: 'Internal error' });
  expect(strErr.code).toBe('HTTP_500');
  expect(strErr.message).toBe('Internal error');
});

test('mock mode status, quorum, release codes, forensics gate, and tamper flow match api_contract.md', async () => {
  api.setMockModePreference(true);
  expect(api.isMockMode()).toBe(true);

  await api.login('admin', 'demo');
  const reset = await api.resetSystem('hard');
  expect(reset.state).toBe('MERKLE_ANCHORED');

  const initialStatus = await api.getStatus();
  expect(initialStatus.epoch).toBe(reset.epoch);
  expect(initialStatus.threshold).toBe(3);
  expect(initialStatus.tokens_ready).toBe(false);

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
  expect(codes.sms.startsWith('GP1 ')).toBe(true);

  // Forensics blocked while archive is closed
  await expect(api.analyzeLeak({ preset: 'clean_c7' })).rejects.toMatchObject({
    code: 'ARCHIVE_CLOSED',
    status: 409,
  });

  // Open archive with 3 shares, then analyze & test tamper alert
  await api.submitQuorumShare(reset.epoch, 'archive', 'a1', { id: 'trustee:1', seed: 'k1' });
  await api.submitQuorumShare(reset.epoch, 'archive', 'a2', { id: 'trustee:2', seed: 'k2' });
  const arch = await api.submitQuorumShare(reset.epoch, 'archive', 'a3', { id: 'trustee:3', seed: 'k3' });
  expect(arch.result).toBe('archive_open');

  const report = await api.analyzeLeak({ preset: 'collusion_2c' });
  expect(report.verdict).toBe('MIXED_SOURCES');
  expect(report.disclaimer).toBe('A result names a paper copy, never a guilty person.');

  await api.setTamperMode('paper_questions');
  await expect(api.analyzeLeak({ preset: 'clean_c7' })).rejects.toMatchObject({
    code: 'TAMPER_DETECTED',
  });
  await api.setTamperMode('off');
});

test('fairness, merkle 10-hash proof, and audit verify match api_contract.md shapes', async () => {
  api.setMockModePreference(true);
  const fairness = await api.getFairness();
  expect(fairness.constraints.papers).toBe(1000);
  expect(fairness.constraints.max_per_setter_seen <= 6).toBe(true);

  const proof = await api.getMerkleProof(1, 1);
  expect(proof.proof.length).toBe(10);
  expect(proof.ok).toBe(true);

  const audit = await api.verifyAuditChain();
  expect(audit.ok).toBe(true);
  expect(audit.checkpoints_ok).toBe(audit.checkpoints);
});
