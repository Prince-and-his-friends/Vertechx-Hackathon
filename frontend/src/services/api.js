import { getConfiguredBackendUrl, signedFetch } from '../lib/signedFetch.js';

const TOKEN_KEY = 'ghost_auth_token';
const ROLE_KEY = 'ghost_auth_role';
const EXPIRES_KEY = 'ghost_auth_expires';
const MOCK_PREF_KEY = 'ghost_use_mocks';
const MOCK_SOURCE_KEY = 'sealvault_demo_reason';
const FALLBACK_MSG_KEY = 'sealvault_fallback_notice';
const BACKEND_URL_KEY = 'sealvault_backend_url';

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

function getLocalStorageSafe() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function emitBackendModeChange() {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('ghost:backend-mode'));
  } catch {
    // non-browser (tests)
  }
}

export function getBackendUrl() {
  return getLocalStorageSafe()?.getItem(BACKEND_URL_KEY)?.trim() || getConfiguredBackendUrl();
}

export function setBackendUrl(rawUrl) {
  const cleaned = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (cleaned) {
    let parsed;
    try {
      parsed = new URL(cleaned);
    } catch {
      throw new ApiError('INVALID_BACKEND_URL', 'Please enter a valid public HTTPS tunnel URL.', {}, 400);
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new ApiError(
        'INVALID_BACKEND_URL',
        'Live tunnel URL must start with https:// and contain no query string or credentials.',
        {},
        400,
      );
    }
  }
  const ls = getLocalStorageSafe();
  if (ls) {
    if (cleaned) ls.setItem(BACKEND_URL_KEY, cleaned);
    else ls.removeItem(BACKEND_URL_KEY);
  }
  emitBackendModeChange();
  return cleaned;
}

export function isMockMode() {
  const storage = getStorage();
  const pref = storage?.getItem(MOCK_PREF_KEY);
  if (pref === '1') return true;
  if (pref === '0') return false;
  return typeof import.meta !== 'undefined' && import.meta.env?.VITE_USE_MOCKS === '1';
}

export function hasExplicitModePreference() {
  const pref = getStorage()?.getItem(MOCK_PREF_KEY);
  return pref === '1' || pref === '0';
}

export function getDemoReason() {
  return getStorage()?.getItem(MOCK_SOURCE_KEY) || '';
}

export function getFallbackNotice() {
  return getStorage()?.getItem(FALLBACK_MSG_KEY) || '';
}

export function clearFallbackNotice() {
  getStorage()?.removeItem(FALLBACK_MSG_KEY);
  emitBackendModeChange();
}

export function setMockModePreference(enabled, reason = 'manual') {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(MOCK_PREF_KEY, enabled ? '1' : '0');
  if (enabled) {
    storage.setItem(MOCK_SOURCE_KEY, reason);
  } else {
    storage.removeItem(MOCK_SOURCE_KEY);
    storage.removeItem(FALLBACK_MSG_KEY);
  }
  emitBackendModeChange();
}

export function isOfflineTransportError(err) {
  if (!err) return false;
  return (
    err.code === 'BACKEND_OFFLINE' ||
    err.code === 'NETWORK_ERROR' ||
    err.code === 'TIMEOUT' ||
    err.status === 502 ||
    err.status === 503 ||
    err.status === 504 ||
    err.status === 530
  );
}

export function triggerOfflineFallback(message) {
  const storage = getStorage();
  if (storage) {
    storage.setItem(MOCK_PREF_KEY, '1');
    storage.setItem(MOCK_SOURCE_KEY, 'offline');
    storage.setItem(
      FALLBACK_MSG_KEY,
      message || 'Backend server is offline or unreachable — switched automatically to Interactive Demo mode.',
    );
  }
  emitBackendModeChange();
}

export function switchToDemoMode() {
  setMockModePreference(true, 'manual');
  emitBackendModeChange();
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
  const backendUrl = getBackendUrl();
  if (backendUrl) {
    headers['X-Ghost-Backend-Url'] = backendUrl;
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
    throw new ApiError(
      err?.code || 'SIGNED_FETCH_ERROR',
      err?.message || 'Signed request failed.',
      err?.extra || {},
      err?.status || 0,
    );
  }
  return handleResponse(res);
}

async function withOfflineFallback(liveCall, fallbackCall) {
  if (isMockMode()) {
    return fallbackCall();
  }
  try {
    return await liveCall();
  } catch (err) {
    if (isOfflineTransportError(err)) {
      triggerOfflineFallback(
        err?.message && err.code === 'TIMEOUT'
          ? 'Live backend timed out (server offline) — switched automatically to Interactive Demo mode.'
          : 'Backend server is offline or unreachable — switched automatically to Interactive Demo mode.',
      );
      return fallbackCall();
    }
    throw err;
  }
}

export async function probeBackendHealth({ urlOverride, timeoutMs = 3000 } = {}) {
  if (typeof urlOverride === 'string') {
    setBackendUrl(urlOverride);
  }
  try {
    const res = await apiFetch('/api/health', { timeoutMs });
    return { ok: true, data: res };
  } catch (err) {
    if (isOfflineTransportError(err)) {
      triggerOfflineFallback('Live backend offline — running in Interactive Demo mode.');
    }
    return { ok: false, error: err };
  }
}

export async function connectLiveBackend(urlOverride) {
  if (typeof urlOverride === 'string') {
    setBackendUrl(urlOverride);
  }
  try {
    const data = await apiFetch('/api/health', { timeoutMs: 4000 });
    const current = getAuthSession();
    if (current.token && current.token.startsWith('mock-jwt-')) {
      clearAuthSession();
    }
    setMockModePreference(false);
    return { ok: true, data };
  } catch (err) {
    const msg = isOfflineTransportError(err)
      ? 'Live backend is still offline — remaining in Interactive Demo mode.'
      : err?.message || 'Unable to verify live backend.';
    if (isOfflineTransportError(err)) {
      triggerOfflineFallback(msg);
    }
    return { ok: false, error: err instanceof ApiError ? err : new ApiError('BACKEND_OFFLINE', msg, {}, 503) };
  }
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
  return withOfflineFallback(
    () => apiFetch('/api/health'),
    () => ({ status: 'ok', mock: true }),
  );
}

export async function login(username, password) {
  const demoLogin = () => {
    const role = username.toLowerCase().includes('analyst') ? 'analyst' : 'admin';
    const session = {
      token: `mock-jwt-${role}-${nowSec()}`,
      role,
      expires: nowSec() + 36000,
    };
    setAuthSession(session);
    return session;
  };
  return withOfflineFallback(
    async () => {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { username, password },
      });
      setAuthSession(res);
      return res;
    },
    demoLogin,
  );
}

export async function getChallenge() {
  return withOfflineFallback(
    () => apiFetch('/api/challenge'),
    () => ({ nonce: makeHex(nowSec(), 64), expires_in: 120 }),
  );
}

export async function getStatus() {
  return withOfflineFallback(
    () => apiFetch('/api/status'),
    () => {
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
    },
  );
}

export async function submitQuorumShare(epoch, kind, share, trusteeCred) {
  return withOfflineFallback(
    () => trusteeSignedFetch('POST', `/api/quorum/${epoch}/shares`, { kind, share }, trusteeCred),
    () => {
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
    },
  );
}

export async function submitCompromiseSwitch(epoch, trusteeCred, revoke = 1, nextVersion = 2) {
  return withOfflineFallback(
    () => trusteeSignedFetch('POST', '/api/compromise', { epoch, revoke, new: nextVersion }, trusteeCred),
    () => {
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
    },
  );
}

export async function getReleaseCodes(epoch, center) {
  return withOfflineFallback(
    () => apiFetch(`/api/release/${epoch}/${center}/codes`, { auth: true }),
    () => {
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
    },
  );
}

export async function closeArchive() {
  return withOfflineFallback(
    () => apiFetch('/api/archive/close', { method: 'POST', auth: true }),
    () => {
      mockState.archive_open = false;
      mockState.quorum.archive = 0;
      mockState.trusteesSeen.archive.clear();
      appendMockAudit('ARCHIVE_CLOSED', {}, true);
      return { archive_open: false };
    },
  );
}

export async function resetSystem(mode = 'soft') {
  return withOfflineFallback(
    () =>
      apiFetch(`/api/admin/reset?mode=${encodeURIComponent(mode)}`, {
        method: 'POST',
        auth: true,
        timeoutMs: mode === 'hard' ? 120000 : 20000,
      }),
    () => {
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
    },
  );
}

export async function closeExam() {
  return withOfflineFallback(
    () => apiFetch('/api/admin/close-exam', { method: 'POST', auth: true }),
    () => {
      mockState.state = 'EXAM_CLOSED';
      appendMockAudit('EXAM_CLOSED', { epoch: mockState.epoch }, true);
      return { state: 'EXAM_CLOSED', chain_head: mockState.chain_head };
    },
  );
}

export async function markAuditDone() {
  return withOfflineFallback(
    () => apiFetch('/api/admin/audit-done', { method: 'POST', auth: true }),
    () => {
      mockState.state = 'AUDIT_DONE';
      appendMockAudit('AUDIT_DONE', { epoch: mockState.epoch }, true);
      return { state: 'AUDIT_DONE' };
    },
  );
}

export async function saveAnchorRef(url) {
  return withOfflineFallback(
    () =>
      apiFetch('/api/admin/anchor-ref', {
        method: 'POST',
        body: { url },
        auth: true,
      }),
    () => {
      mockState.external_ref = url;
      return { external_ref: url };
    },
  );
}

let _detBaselinePromise = null;
async function loadDeterministicBaseline() {
  if (!_detBaselinePromise) {
    _detBaselinePromise = import('../data/deterministicAnalytics.json').then((m) => m.default || m);
  }
  return _detBaselinePromise;
}

export async function getFairness() {
  return withOfflineFallback(
    () => apiFetch('/api/fairness'),
    async () => {
      const base = await loadDeterministicBaseline();
      return {
        ...base.fairness,
        epoch: mockState.epoch,
      };
    },
  );
}

// The four analytics models are computed once per epoch on the server (or shipped precomputed
// for the demo). Keep one copy per epoch here so actions on the console never re-download them.
const _analyticsByEpoch = new Map();

function analyticsKey(epoch) {
  return `${isMockMode() ? 'demo' : getBackendUrl() || 'origin'}|${epoch}`;
}

function analyticsReady(res) {
  return Boolean(res) && res.difficulty?.available !== false && res.similarity?.available !== false;
}

/**
 * @param {{ epoch?: number|null, force?: boolean }} [opts] pass the active epoch to reuse
 *   the copy already loaded for it; force skips the cache (after "Recompute").
 */
export async function getAnalyticsDashboard({ epoch = null, force = false } = {}) {
  if (!force && epoch != null && _analyticsByEpoch.has(analyticsKey(epoch))) {
    return _analyticsByEpoch.get(analyticsKey(epoch));
  }
  const res = await fetchAnalyticsDashboard();
  if (analyticsReady(res) && res.epoch != null) {
    _analyticsByEpoch.clear(); // only the active epoch is ever shown
    _analyticsByEpoch.set(analyticsKey(res.epoch), res);
  }
  return res;
}

async function fetchAnalyticsDashboard() {
  return withOfflineFallback(
    () => apiFetch('/api/analytics/dashboard'),
    async () => {
      const base = await loadDeterministicBaseline();
      return {
        epoch: mockState.epoch,
        fairness: { ...base.fairness, epoch: mockState.epoch },
        difficulty: { ...base.difficulty, epoch: mockState.epoch },
        similarity: { ...base.similarity, epoch: mockState.epoch },
        progress: {
          epoch: mockState.epoch,
          status: 'COMPLETE',
          processed: 499500,
          total: 499500,
          percent: 100,
          batches: [
            { processed: 124875, total: 499500 },
            { processed: 249750, total: 499500 },
            { processed: 374625, total: 499500 },
            { processed: 499500, total: 499500 },
          ],
          duration_ms: base.similarity?.duration_ms || 38,
        },
      };
    },
  );
}

export async function getSinglePaperSimilarity(center, version) {
  return withOfflineFallback(
    () => apiFetch(`/api/analytics/similarity/paper/${center}/${version}`),
    async () => {
      const base = await loadDeterministicBaseline();
      const c = Number(center);
      const v = Number(version);
      const targetPaper = `C${String(c).padStart(3, '0')}-v${v}`;
      const fromTop = (base.similarity?.high_pairs || [])
        .filter((p) => p.paper_a === targetPaper || p.paper_b === targetPaper)
        .map((p) => {
          const isA = p.paper_a === targetPaper;
          return {
            center: isA ? p.center_b : p.center_a,
            version: isA ? p.version_b : p.version_a,
            paper: isA ? p.paper_b : p.paper_a,
            shared_questions: p.shared_questions,
            jaccard_pct: p.jaccard_pct,
            overlap_pct: p.overlap_pct,
            status: p.status,
          };
        });
      return {
        available: true,
        epoch: mockState.epoch,
        center: c,
        version: v,
        paper: targetPaper,
        peers_compared: 999,
        max_overlap_pct: fromTop[0]?.overlap_pct ?? base.similarity?.max_overlap_pct ?? 20,
        max_jaccard_pct: fromTop[0]?.jaccard_pct ?? base.similarity?.max_jaccard_pct ?? 11.11,
        top_peers: fromTop.length > 0 ? fromTop : (base.similarity?.top_20_pairs || []).slice(0, 12).map((p) => ({
          center: p.center_b,
          version: p.version_b,
          paper: p.paper_b,
          shared_questions: p.shared_questions,
          jaccard_pct: p.jaccard_pct,
          overlap_pct: p.overlap_pct,
          status: p.status,
        })),
        same_version_distribution: [],
        note: 'Offline pre-computed epoch baseline.',
      };
    },
  );
}

export async function getAnalyticsProgress() {
  return withOfflineFallback(
    () => apiFetch('/api/analytics/progress'),
    () => ({
      epoch: mockState.epoch,
      status: 'COMPLETE',
      processed: 499500,
      total: 499500,
      percent: 100,
      batches: [
        { processed: 124875, total: 499500 },
        { processed: 249750, total: 499500 },
        { processed: 374625, total: 499500 },
        { processed: 499500, total: 499500 },
      ],
    }),
  );
}

export async function recomputeAnalytics() {
  return withOfflineFallback(
    () => apiFetch('/api/analytics/recompute', { method: 'POST', auth: true }),
    () => ({ status: 'COMPLETE', epoch: mockState.epoch }),
  );
}

export async function getAnchor() {
  return withOfflineFallback(
    () => apiFetch('/api/anchor'),
    () => ({
      epoch: mockState.epoch,
      root: mockState.root,
      root_sig: mockState.root_sig,
      sign_pub: mockState.sign_pub,
      sign_fpr: mockState.sign_fpr,
      audit_pub: mockState.audit_pub,
      audit_fpr: mockState.audit_fpr,
      r0: mockState.r0,
      chain_head: mockState.chain_head,
      external_ref: mockState.external_ref || 'https://gist.github.com/example/sealvault-anchor',
    }),
  );
}

export async function getMerkleProof(center, version) {
  return withOfflineFallback(
    () => apiFetch(`/api/merkle/proof/${center}/${version}`),
    () => {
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
    },
  );
}

export async function getForensicsPresets() {
  return withOfflineFallback(
    () => apiFetch('/api/forensics/presets', { auth: true }),
    () => MOCK_PRESETS,
  );
}

export async function analyzeLeak({ text, preset }) {
  return withOfflineFallback(
    () => {
      const body = preset ? { preset } : { text };
      return apiFetch('/api/forensics/analyze', {
        method: 'POST',
        body,
        auth: true,
        timeoutMs: 30000,
      });
    },
    () => buildMockForensicsReport(preset, text),
  );
}

export async function setTamperMode(mode) {
  return withOfflineFallback(
    () =>
      apiFetch('/api/forensics/tamper', {
        method: 'POST',
        body: { mode },
        auth: true,
      }),
    () => {
      mockState.tamper = mode;
      appendMockAudit('TAMPER_TOGGLE', { mode }, false);
      return {
        mode,
        target: mode === 'off' ? null : { center: 7, version: 1 },
      };
    },
  );
}

export async function getAuditLog(limit = 200) {
  return withOfflineFallback(
    () => apiFetch(`/api/audit?limit=${encodeURIComponent(limit)}`, { auth: true }),
    () => ({
      epoch: mockState.epoch,
      head: mockState.chain_head,
      entries: mockState.audit_entries.slice(-limit),
    }),
  );
}

export async function verifyAuditChain() {
  return withOfflineFallback(
    () => apiFetch('/api/audit/verify', { method: 'POST', auth: true }),
    () => {
      const ckpts = mockState.audit_entries.filter((e) => e.checkpoint).length;
      return {
        ok: true,
        length: mockState.audit_entries.length,
        checkpoints: ckpts,
        checkpoints_ok: true,
        first_bad_id: null,
        reason: null,
      };
    },
  );
}

// Time-lock demo endpoints (only rendered when status.timelock === true)
export async function createTimelockDemo(text) {
  return withOfflineFallback(
    () => apiFetch('/api/timelock/demo', { method: 'POST', body: { text }, auth: true }),
    () => {
      const id = `tl-${nowSec()}`;
      mockState.timelockDemos[id] = { unlockAt: nowSec() + 18, text };
      return { id, round: mockState.r0 + 6, unlock_at: nowSec() + 18 };
    },
  );
}

export async function getTimelockDemo(id) {
  return withOfflineFallback(
    () => apiFetch(`/api/timelock/demo/${encodeURIComponent(id)}`, { auth: true }),
    () => {
      const item = mockState.timelockDemos[id];
      const left = item ? Math.max(0, item.unlockAt - nowSec()) : 0;
      return {
        status: left === 0 ? 'open' : 'locked',
        relay_has_beacon: left === 0,
        seconds_left: left,
        text: left === 0 ? item?.text || '' : null,
      };
    },
  );
}

export async function submitBeacon(round, signature) {
  return withOfflineFallback(
    () =>
      apiFetch('/api/beacon', {
        method: 'POST',
        body: { round, signature },
        auth: true,
      }),
    () => ({ ok: true }),
  );
}

export function mockDebugFastForwardT0() {
  if (isMockMode()) {
    mockState.t0 = nowSec() - 1;
    advanceMockReleaseIfReady();
  }
}
