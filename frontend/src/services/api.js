import { signedFetch } from '../lib/signedFetch.js';

const TOKEN_KEY = 'ghost_auth_token';
const ROLE_KEY = 'ghost_auth_role';
const EXPIRES_KEY = 'ghost_auth_expires';
const MOCK_PREF_KEY = 'ghost_use_mocks';

export class ApiError extends Error {
  constructor(code, message, extra = {}, status = 0) {
    super(message || code || 'Request failed');
    this.name = 'ApiError';
    this.code = code || 'REQUEST_FAILED';
    this.extra = extra || {};
    this.status = status;
  }
}

export function parseApiError(status, payload) {
  const detail = payload && typeof payload === 'object' ? payload.detail : null;
  if (detail && typeof detail === 'object') {
    const { error, message, ...extra } = detail;
    return new ApiError(error || `HTTP_${status}`, message || 'Request failed', extra, status);
  }
  if (typeof detail === 'string') {
    return new ApiError(`HTTP_${status}`, detail, {}, status);
  }
  return new ApiError(`HTTP_${status}`, payload?.message || `HTTP ${status}`, {}, status);
}

function getStorage() {
  return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
}

export function isMockMode() {
  const storage = getStorage();
  const pref = storage?.getItem(MOCK_PREF_KEY);
  if (pref === '1') return true;
  if (pref === '0') return false;
  return typeof import.meta !== 'undefined' && import.meta.env?.VITE_USE_MOCKS === '1';
}

export function setMockModePreference(enabled) {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(MOCK_PREF_KEY, enabled ? '1' : '0');
}

export function getAuthSession() {
  const storage = getStorage();
  if (!storage) return { token: null, role: null, expires: 0 };
  const token = storage.getItem(TOKEN_KEY);
  const role = storage.getItem(ROLE_KEY);
  const expires = Number(storage.getItem(EXPIRES_KEY) || 0);
  if (!token) return { token: null, role: null, expires: 0 };
  if (expires && expires < Math.floor(Date.now() / 1000)) {
    clearAuthSession();
    return { token: null, role: null, expires: 0 };
  }
  return { token, role, expires };
}

// Route guards listen for this event so a sign-out / expiry / 401 anywhere locks every view at once.
function emitAuthChange() {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('ghost:auth'));
  } catch {
    // non-browser (tests)
  }
}

export function setAuthSession({ token, role, expires }) {
  const storage = getStorage();
  if (!storage) return;
  if (token) storage.setItem(TOKEN_KEY, token);
  if (role) storage.setItem(ROLE_KEY, role);
  if (expires) storage.setItem(EXPIRES_KEY, String(expires));
  emitAuthChange();
}

export function clearAuthSession() {
  const storage = getStorage();
  if (!storage) return;
  const had = storage.getItem(TOKEN_KEY);
  storage.removeItem(TOKEN_KEY);
  storage.removeItem(ROLE_KEY);
  storage.removeItem(EXPIRES_KEY);
  if (had) emitAuthChange();
}

async function handleResponse(res) {
  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  if (!res.ok) {
    if (res.status === 401) {
      const code = data?.detail?.error;
      if (code === 'NOT_AUTHENTICATED') {
        clearAuthSession();
      }
    }
    throw parseApiError(res.status, data);
  }
  return data;
}

async function apiFetch(path, { method = 'GET', body, auth = false, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = {};

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (auth) {
    const { token } = getAuthSession();
    if (!token) {
      clearTimeout(timer);
      throw new ApiError('NOT_AUTHENTICATED', 'Sign in required before calling this endpoint.', {}, 401);
    }
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    return await handleResponse(res);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err?.name === 'AbortError') {
      throw new ApiError('TIMEOUT', 'Request timed out waiting for server response.', {}, 408);
    }
    throw new ApiError('NETWORK_ERROR', err?.message || 'Unable to reach backend server.', {}, 0);
  } finally {
    clearTimeout(timer);
  }
}

async function trusteeSignedFetch(method, path, body, trusteeCred) {
  if (!trusteeCred?.id || !trusteeCred?.seed) {
    throw new ApiError('NOT_AUTHENTICATED', 'Scan a valid trustee card first.', {}, 401);
  }
  let res;
  try {
    res = await signedFetch(method, path, body, trusteeCred);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('SIGNED_FETCH_ERROR', err?.message || 'Signed request failed.', {}, 0);
  }
  return handleResponse(res);
}

// ============================================================================
// Temporary Mock Fixtures (strictly matching shared/api_contract.md)
// ============================================================================
const nowSec = () => Math.floor(Date.now() / 1000);

function makeHex(seedNum, len = 64) {
  let out = '';
  let x = (seedNum * 2654435761) >>> 0;
  while (out.length < len) {
    x = ((x ^ (x << 13)) ^ (x >>> 17) ^ (x << 5)) >>> 0;
    out += x.toString(16).padStart(8, '0');
  }
  return out.slice(0, len);
}

function createInitialMockState() {
  const tNow = nowSec();
  return {
    epoch: 7,
    state: 'MERKLE_ANCHORED',
    active_version: 1,
    timelock: false,
    t0: tNow + 180,
    r0: 14892110,
    quorum: { release: 0, archive: 0, switch: 0 },
    trusteesSeen: { release: new Set(), archive: new Set(), switch: new Set() },
    tokens_ready: false,
    archive_open: false,
    tamper: 'off',
    external_ref: '',
    root: makeHex(701, 64),
    root_sig: 'mockRootSig_Ed25519_Base64Url_NoPadding_0123456789abcdef',
    sign_pub: 'mockSignPub_Ed25519_32B_Base64Url',
    sign_fpr: 'A4F9-21BC-8E04-77D1',
    audit_pub: 'mockAuditPub_Ed25519_32B_Base64Url',
    audit_fpr: 'C912-0B4E-55A3-11F8',
    chain_head: makeHex(909, 64),
    audit_entries: [
      { id: 1, ts: tNow - 90, type: 'EPOCH_INIT', data: { epoch: 7 }, hash: makeHex(901, 64), checkpoint: true },
      { id: 2, ts: tNow - 72, type: 'BANK_LOCKED', data: { questions: 3000, papers: 1000 }, hash: makeHex(902, 64), checkpoint: true },
      { id: 3, ts: tNow - 40, type: 'PAPERS_SEALED', data: { centers: 500, versions: 2 }, hash: makeHex(903, 64), checkpoint: true },
      { id: 4, ts: tNow - 35, type: 'MERKLE_ANCHORED', data: { leaves: 1000, depth: 10 }, hash: makeHex(909, 64), checkpoint: true },
    ],
    timelockDemos: {},
  };
}

let mockState = createInitialMockState();

function appendMockAudit(type, data, checkpoint = true) {
  const nextId = mockState.audit_entries.length + 1;
  const hash = makeHex(900 + nextId * 13, 64);
  mockState.chain_head = hash;
  mockState.audit_entries.push({
    id: nextId,
    ts: nowSec(),
    type,
    data,
    hash,
    checkpoint,
  });
}

function advanceMockReleaseIfReady() {
  if (
    mockState.state === 'QUORUM_ARMED' &&
    mockState.quorum.release >= 3 &&
    nowSec() >= mockState.t0
  ) {
    mockState.state = 'RELEASE_OPEN';
    mockState.tokens_ready = true;
    appendMockAudit('RELEASE_OPEN', { version: mockState.active_version, centers: 500 }, true);
  }
}

const MOCK_PRESETS = [
  { id: 'clean', name: 'Clean Leak (Center 7)', description: '30 exact questions from Center 7 v1 with intact option permutations.', expected_verdict: 'SINGLE_SOURCE' },
  { id: 'altered', name: 'Altered Leak (Center 123)', description: 'Paraphrased stems and reordered options tracing back to Center 123 v1.', expected_verdict: 'SINGLE_SOURCE' },
  { id: 'collusion_2', name: '2-Center Collusion (7 + 123)', description: 'Mixed 30-question leak assembled across Centers 7 and 123.', expected_verdict: 'MIXED_SOURCES' },
  { id: 'fabricated', name: 'Fabricated Noise', description: 'Non-bank / forged items designed to test uncertainty reporting.', expected_verdict: 'LIKELY_FABRICATED' },
  { id: 'collusion_3', name: '3-Center Mix', description: 'Leak combining items from three distributed exam centers.', expected_verdict: 'MIXED_SOURCES' },
  { id: 'assembled', name: 'Assembled Fabrication', description: 'Synthetically stitched distractors and out-of-bank stems.', expected_verdict: 'LIKELY_FABRICATED' },
  { id: 'setter_side', name: 'Setter-Side Leak', description: 'Concentrated items from a single setter across multiple centers.', expected_verdict: 'SETTER_SIDE_LEAK' },
  { id: 'reordered_full', name: 'Full Option Reorder', description: 'All items reordered to test permutation resilience.', expected_verdict: 'SINGLE_SOURCE' },
  { id: 'reordered_partial', name: 'Partial Option Reorder', description: 'Mixed canonical and watermarked option orders.', expected_verdict: 'SINGLE_SOURCE' },
  { id: 'excerpt_3', name: '3-Question Excerpt', description: 'Minimal excerpt testing the INCONCLUSIVE threshold.', expected_verdict: 'INCONCLUSIVE' },
];

function buildMockForensicsReport(presetId, text) {
  if (mockState.tamper !== 'off') {
    throw new ApiError(
      'TAMPER_DETECTED',
      'Merkle integrity verification failed before forensic attribution.',
      {
        bad_indices: [6],
        bad_leaves: [{ center: 7, version: 1 }],
      },
      409,
    );
  }
  if (!mockState.archive_open) {
    throw new ApiError(
      'ARCHIVE_CLOSED',
      'Archive quorum (3 of 5) is required before running forensics.',
      {},
      409,
    );
  }

  const key = presetId || (text?.toLowerCase().includes('forged') ? 'fabricated' : 'clean');

  if (key === 'fabricated' || key === 'assembled') {
    return {
      merkle: { ok: true, root: mockState.root },
      summary: { leaked: 18, exact: 0, altered: 2, unmatched: 16 },
      matches: [
        { leak_pos: 1, q_id: 412, score: 0.41, kind: 'altered', observed_perm: null },
        { leak_pos: 2, q_id: null, score: 0.08, kind: 'unmatched', observed_perm: null },
      ],
      candidates: [
        { center: 7, version: 1, s_q: 1.4, o: 0.2, score: 1.6, matched: 2 },
        { center: 88, version: 1, s_q: 1.1, o: 0.1, score: 1.2, matched: 1 },
      ],
      cover: [],
      verdict: 'LIKELY_FABRICATED',
      tier: 'HIGH',
      gap: 14.0,
      setter_flag: { raised: false, setter: null },
      notes: ['88.9% of items failed bank matching above threshold.', 'Treated as likely fabricated or out-of-bank material.'],
      disclaimer: 'A result names a paper copy, never a guilty person.',
    };
  }

  if (key === 'collusion_2' || key === 'collusion_3') {
    const centers = key === 'collusion_3' ? [7, 123, 219] : [7, 123];
    return {
      merkle: { ok: true, root: mockState.root },
      summary: { leaked: 30, exact: 22, altered: 6, unmatched: 2 },
      matches: [
        { leak_pos: 1, q_id: 108, score: 1.0, kind: 'exact', observed_perm: 14 },
        { leak_pos: 2, q_id: 419, score: 1.0, kind: 'exact', observed_perm: 9 },
        { leak_pos: 3, q_id: 902, score: 0.87, kind: 'altered', observed_perm: 21 },
      ],
      candidates: centers.map((c, idx) => ({
        center: c,
        version: 1,
        s_q: 14 - idx * 3,
        o: 6.4 - idx * 1.4,
        score: 20.4 - idx * 4.4,
        matched: 15 - idx * 4,
      })),
      cover: centers.map((c, idx) => ({
        center: c,
        version: 1,
        questions: [108 + idx * 100, 204 + idx * 100, 319 + idx * 100, 440 + idx * 100],
        s_q: 14 - idx * 3,
        o: 6.4 - idx * 1.4,
      })),
      verdict: 'MIXED_SOURCES',
      tier: 'HIGH',
      gap: 9.8,
      setter_flag: { raised: false, setter: null },
      notes: [`Set cover requires ${centers.length} paper copies to explain matched items.`],
      disclaimer: 'A result names a paper copy, never a guilty person.',
    };
  }

  if (key === 'setter_side') {
    return {
      merkle: { ok: true, root: mockState.root },
      summary: { leaked: 24, exact: 18, altered: 4, unmatched: 2 },
      matches: [
        { leak_pos: 1, q_id: 511, score: 1.0, kind: 'exact', observed_perm: 0 },
      ],
      candidates: [
        { center: 41, version: 1, s_q: 4.0, o: 0.4, score: 4.4, matched: 4 },
        { center: 199, version: 1, s_q: 3.0, o: 0.2, score: 3.2, matched: 3 },
      ],
      cover: [
        { center: 41, version: 1, questions: [511, 518, 522, 539], s_q: 4.0, o: 0.4 },
      ],
      verdict: 'SETTER_SIDE_LEAK',
      tier: 'MEDIUM',
      gap: 6.1,
      setter_flag: { raised: true, setter: 12 },
      notes: ['16 matched items belong to Setter 12 across unrelated papers without option watermarks.'],
      disclaimer: 'A result names a paper copy, never a guilty person.',
    };
  }

  if (key === 'excerpt_3') {
    return {
      merkle: { ok: true, root: mockState.root },
      summary: { leaked: 3, exact: 2, altered: 0, unmatched: 1 },
      matches: [
        { leak_pos: 1, q_id: 108, score: 1.0, kind: 'exact', observed_perm: 14 },
        { leak_pos: 2, q_id: 215, score: 1.0, kind: 'exact', observed_perm: 5 },
      ],
      candidates: [
        { center: 7, version: 1, s_q: 2.0, o: 1.2, score: 3.2, matched: 2 },
        { center: 42, version: 1, s_q: 1.0, o: 0.1, score: 1.1, matched: 1 },
      ],
      cover: [{ center: 7, version: 1, questions: [108, 215], s_q: 2.0, o: 1.2 }],
      verdict: 'INCONCLUSIVE',
      tier: 'LOW',
      gap: 2.1,
      setter_flag: { raised: false, setter: null },
      notes: ['Only 2 matched items; below minimum confidence threshold for definitive source attribution.'],
      disclaimer: 'A result names a paper copy, never a guilty person.',
    };
  }

  const targetCenter = key === 'altered' ? 123 : 7;
  return {
    merkle: { ok: true, root: mockState.root },
    summary: { leaked: 30, exact: key === 'altered' ? 11 : 27, altered: key === 'altered' ? 16 : 2, unmatched: 1 },
    matches: [
      { leak_pos: 1, q_id: 108, score: 1.0, kind: 'exact', observed_perm: 14 },
      { leak_pos: 2, q_id: 244, score: 0.96, kind: 'exact', observed_perm: 7 },
      { leak_pos: 3, q_id: 517, score: 0.84, kind: 'altered', observed_perm: 19 },
    ],
    candidates: [
      { center: targetCenter, version: 1, s_q: 27.4, o: 11.8, score: 39.2, matched: 29 },
      { center: 304, version: 1, s_q: 5.0, o: 0.4, score: 5.4, matched: 5 },
      { center: 19, version: 1, s_q: 3.0, o: 0.1, score: 3.1, matched: 3 },
    ],
    cover: [
      { center: targetCenter, version: 1, questions: [108, 244, 517, 622, 811, 904], s_q: 27.4, o: 11.8 },
    ],
    verdict: 'SINGLE_SOURCE',
    tier: 'HIGH',
    gap: 33.8,
    setter_flag: { raised: false, setter: null },
    notes: [`Strong question overlap and option-permutation watermark alignment with Center ${targetCenter} v1.`],
    disclaimer: 'A result names a paper copy, never a guilty person.',
  };
}

// ============================================================================
// Public API Client Functions
// ============================================================================

export async function health() {
  if (isMockMode()) {
    return { status: 'ok', mock: true };
  }
  return apiFetch('/api/health');
}

export async function login(username, password) {
  if (isMockMode()) {
    const role = username.toLowerCase().includes('analyst') ? 'analyst' : 'admin';
    const session = {
      token: `mock-jwt-${role}-${nowSec()}`,
      role,
      expires: nowSec() + 36000,
    };
    setAuthSession(session);
    return session;
  }
  const res = await apiFetch('/api/auth/login', {
    method: 'POST',
    body: { username, password },
  });
  setAuthSession(res);
  return res;
}

export async function getChallenge() {
  if (isMockMode()) {
    return { nonce: makeHex(nowSec(), 64), expires_in: 120 };
  }
  return apiFetch('/api/challenge');
}

export async function getStatus() {
  if (isMockMode()) {
    advanceMockReleaseIfReady();
    return {
      epoch: mockState.epoch,
      state: mockState.state,
      active_version: mockState.active_version,
      timelock: mockState.timelock,
      t0: mockState.t0,
      r0: mockState.r0,
      server_time: nowSec(),
      threshold: 3,
      quorum: { ...mockState.quorum },
      tokens_ready: mockState.tokens_ready,
      archive_open: mockState.archive_open,
      tamper: mockState.tamper,
    };
  }
  return apiFetch('/api/status');
}

export async function submitQuorumShare(epoch, kind, share, trusteeCred) {
  if (isMockMode()) {
    const trusteeId = trusteeCred?.id || 'trustee:1';
    if (mockState.trusteesSeen[kind]?.has(trusteeId)) {
      throw new ApiError('DUPLICATE', 'Trustee already submitted this share.', {}, 409);
    }
    mockState.trusteesSeen[kind].add(trusteeId);
    const count = mockState.trusteesSeen[kind].size;
    mockState.quorum[kind] = count;

    if (kind === 'release' && count >= 3) {
      mockState.state = 'QUORUM_ARMED';
      appendMockAudit('QUORUM_ARMED', { kind: 'release', count }, true);
      if (nowSec() >= mockState.t0) {
        advanceMockReleaseIfReady();
        return { kind, count, threshold: 3, state: mockState.state, result: 'released' };
      }
      return { kind, count, threshold: 3, state: mockState.state, result: 'armed' };
    }
    if (kind === 'archive' && count >= 3) {
      mockState.archive_open = true;
      appendMockAudit('ARCHIVE_OPEN', { count }, true);
      return { kind, count, threshold: 3, state: mockState.state, result: 'archive_open' };
    }
    return { kind, count, threshold: 3, state: mockState.state, result: 'pending' };
  }
  return trusteeSignedFetch('POST', `/api/quorum/${epoch}/shares`, { kind, share }, trusteeCred);
}

export async function submitCompromiseSwitch(epoch, trusteeCred, revoke = 1, nextVersion = 2) {
  if (isMockMode()) {
    if (mockState.state === 'RELEASE_OPEN' || mockState.state === 'EXAM_CLOSED' || mockState.state === 'AUDIT_DONE') {
      throw new ApiError('WRONG_STATE', 'v2 switch is refused after release opens.', { state: mockState.state }, 409);
    }
    const trusteeId = trusteeCred?.id || 'trustee:1';
    if (mockState.trusteesSeen.switch.has(trusteeId)) {
      throw new ApiError('DUPLICATE', 'Trustee already voted for v2 switch.', {}, 409);
    }
    mockState.trusteesSeen.switch.add(trusteeId);
    const count = mockState.trusteesSeen.switch.size;
    mockState.quorum.switch = count;
    const switched = count >= 3;
    if (switched) {
      mockState.active_version = nextVersion;
      appendMockAudit('V2_SWITCH', { revoke, new: nextVersion }, true);
    }
    return { count, threshold: 3, switched, active_version: mockState.active_version };
  }
  return trusteeSignedFetch('POST', '/api/compromise', { epoch, revoke, new: nextVersion }, trusteeCred);
}

export async function getReleaseCodes(epoch, center) {
  if (isMockMode()) {
    if (!mockState.tokens_ready) {
      throw new ApiError('NOT_RELEASED', 'Tokens are built once quorum is met and T0 is reached.', {}, 409);
    }
    const token =
      'AQAAAA' +
      String(center).padStart(3, '0') +
      '_' +
      makeHex(epoch * 1000 + Number(center), 144).slice(0, 144);
    return {
      center: Number(center),
      version: mockState.active_version,
      token,
      sms: `GP1 ${token}`,
      voice: '4K9M2R7PA-8QW3XN5TB-6YH4ZP9VC-2JM7KD8LF',
      bytes: 116,
      chars: 155,
      voice_chars: 36,
    };
  }
  return apiFetch(`/api/release/${epoch}/${center}/codes`, { auth: true });
}

export async function closeArchive() {
  if (isMockMode()) {
    mockState.archive_open = false;
    mockState.quorum.archive = 0;
    mockState.trusteesSeen.archive.clear();
    appendMockAudit('ARCHIVE_CLOSED', {}, true);
    return { archive_open: false };
  }
  return apiFetch('/api/archive/close', { method: 'POST', auth: true });
}

export async function resetSystem(mode = 'soft') {
  if (isMockMode()) {
    if (mode === 'hard') {
      const nextEpoch = mockState.epoch + 1;
      mockState = createInitialMockState();
      mockState.epoch = nextEpoch;
      mockState.root = makeHex(700 + nextEpoch, 64);
      return { state: mockState.state, epoch: mockState.epoch, t0: mockState.t0 };
    }
    mockState.state = 'MERKLE_ANCHORED';
    mockState.active_version = 1;
    mockState.quorum = { release: 0, archive: 0, switch: 0 };
    mockState.trusteesSeen = { release: new Set(), archive: new Set(), switch: new Set() };
    mockState.tokens_ready = false;
    mockState.archive_open = false;
    mockState.tamper = 'off';
    appendMockAudit('SOFT_RESET', { epoch: mockState.epoch }, true);
    return { state: mockState.state, epoch: mockState.epoch, t0: mockState.t0 };
  }
  return apiFetch(`/api/admin/reset?mode=${encodeURIComponent(mode)}`, {
    method: 'POST',
    auth: true,
    timeoutMs: mode === 'hard' ? 120000 : 20000,
  });
}

export async function closeExam() {
  if (isMockMode()) {
    mockState.state = 'EXAM_CLOSED';
    appendMockAudit('EXAM_CLOSED', { epoch: mockState.epoch }, true);
    return { state: 'EXAM_CLOSED', chain_head: mockState.chain_head };
  }
  return apiFetch('/api/admin/close-exam', { method: 'POST', auth: true });
}

export async function markAuditDone() {
  if (isMockMode()) {
    mockState.state = 'AUDIT_DONE';
    appendMockAudit('AUDIT_DONE', { epoch: mockState.epoch }, true);
    return { state: 'AUDIT_DONE' };
  }
  return apiFetch('/api/admin/audit-done', { method: 'POST', auth: true });
}

export async function saveAnchorRef(url) {
  if (isMockMode()) {
    mockState.external_ref = url;
    return { external_ref: url };
  }
  return apiFetch('/api/admin/anchor-ref', {
    method: 'POST',
    body: { url },
    auth: true,
  });
}

export async function getFairness() {
  if (isMockMode()) {
    const exposureV1 = Array.from({ length: 20 }, (_, i) => ({
      setter: i + 1,
      max_in_any_paper: 5 + (i % 2),
    }));
    const exposureV2 = Array.from({ length: 20 }, (_, i) => ({
      setter: i + 21,
      max_in_any_paper: 4 + ((i + 1) % 3),
    }));
    return {
      epoch: mockState.epoch,
      versions: {
        '1': {
          theta: {
            '-1': { min: 27.9, max: 28.28, spread: 0.38 },
            '0': { min: 45.1, max: 45.49, spread: 0.39 },
            '1': { min: 66.2, max: 66.61, spread: 0.41 },
          },
          swaps_used: 1420,
        },
        '2': {
          theta: {
            '-1': { min: 28.0, max: 28.42, spread: 0.42 },
            '0': { min: 45.05, max: 45.47, spread: 0.42 },
            '1': { min: 66.1, max: 66.54, spread: 0.44 },
          },
          swaps_used: 1385,
        },
      },
      constraints: {
        papers: 1000,
        questions_per_paper: 90,
        per_topic: 9,
        max_per_setter_seen: 6,
        unique_sets: true,
        groups_disjoint: true,
      },
      setter_exposure: { '1': exposureV1, '2': exposureV2 },
      sensitivity: { worst: { '-1': 0.43, '0': 0.45, '1': 0.47 }, runs: 20 },
    };
  }
  return apiFetch('/api/fairness');
}

export async function getAnchor() {
  if (isMockMode()) {
    return {
      epoch: mockState.epoch,
      root: mockState.root,
      root_sig: mockState.root_sig,
      sign_pub: mockState.sign_pub,
      sign_fpr: mockState.sign_fpr,
      audit_pub: mockState.audit_pub,
      audit_fpr: mockState.audit_fpr,
      r0: mockState.r0,
      chain_head: mockState.chain_head,
      external_ref: mockState.external_ref || 'https://gist.github.com/example/ghost-paper-anchor',
    };
  }
  return apiFetch('/api/anchor');
}

export async function getMerkleProof(center, version) {
  if (isMockMode()) {
    const c = Number(center);
    const v = Number(version);
    const index = (v - 1) * 500 + (c - 1);
    const tampered = mockState.tamper !== 'off' && c === 7 && v === 1;
    return {
      center: c,
      version: v,
      index,
      leaf: makeHex(index + 100, 64),
      proof: Array.from({ length: 10 }, (_, lvl) => makeHex(index * 31 + lvl + 1, 64)),
      root: mockState.root,
      ok: !tampered,
    };
  }
  return apiFetch(`/api/merkle/proof/${center}/${version}`);
}

export async function getForensicsPresets() {
  if (isMockMode()) {
    return MOCK_PRESETS;
  }
  return apiFetch('/api/forensics/presets', { auth: true });
}

export async function analyzeLeak({ text, preset }) {
  if (isMockMode()) {
    return buildMockForensicsReport(preset, text);
  }
  const body = preset ? { preset } : { text };
  return apiFetch('/api/forensics/analyze', {
    method: 'POST',
    body,
    auth: true,
    timeoutMs: 30000,
  });
}

export async function setTamperMode(mode) {
  if (isMockMode()) {
    mockState.tamper = mode;
    appendMockAudit('TAMPER_TOGGLE', { mode }, false);
    return {
      mode,
      target: mode === 'off' ? null : { center: 7, version: 1 },
    };
  }
  return apiFetch('/api/forensics/tamper', {
    method: 'POST',
    body: { mode },
    auth: true,
  });
}

export async function getAuditLog(limit = 200) {
  if (isMockMode()) {
    return {
      epoch: mockState.epoch,
      head: mockState.chain_head,
      entries: mockState.audit_entries.slice(-limit),
    };
  }
  return apiFetch(`/api/audit?limit=${encodeURIComponent(limit)}`, { auth: true });
}

export async function verifyAuditChain() {
  if (isMockMode()) {
    const ckpts = mockState.audit_entries.filter((e) => e.checkpoint).length;
    return {
      ok: true,
      length: mockState.audit_entries.length,
      checkpoints: ckpts,
      checkpoints_ok: true,
      first_bad_id: null,
      reason: null,
    };
  }
  return apiFetch('/api/audit/verify', { method: 'POST', auth: true });
}

// P2 Time-lock demo endpoints (only rendered when status.timelock === true)
export async function createTimelockDemo(text) {
  if (isMockMode()) {
    const id = `tl-${nowSec()}`;
    mockState.timelockDemos[id] = { unlockAt: nowSec() + 18, text };
    return { id, round: mockState.r0 + 6, unlock_at: nowSec() + 18 };
  }
  return apiFetch('/api/timelock/demo', { method: 'POST', body: { text }, auth: true });
}

export async function getTimelockDemo(id) {
  if (isMockMode()) {
    const item = mockState.timelockDemos[id];
    const left = item ? Math.max(0, item.unlockAt - nowSec()) : 0;
    return {
      status: left === 0 ? 'open' : 'locked',
      relay_has_beacon: left === 0,
      seconds_left: left,
      text: left === 0 ? item?.text || '' : null,
    };
  }
  return apiFetch(`/api/timelock/demo/${encodeURIComponent(id)}`, { auth: true });
}

export async function submitBeacon(round, signature) {
  if (isMockMode()) {
    return { ok: true };
  }
  return apiFetch('/api/beacon', {
    method: 'POST',
    body: { round, signature },
    auth: true,
  });
}

// Helper for instant mock T0 advance during local offline UI demo only (not a backend endpoint)
export function mockDebugFastForwardT0() {
  if (isMockMode()) {
    mockState.t0 = nowSec() - 1;
    advanceMockReleaseIfReady();
  }
}
