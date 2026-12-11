import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Copy,
  DatabaseZap,
  ExternalLink,
  Link2,
  Lock,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Timer,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import {
  clearFallbackNotice,
  closeExam,
  connectLiveBackend,
  createTimelockDemo,
  getAnalyticsDashboard,
  getAnalyticsProgress,
  getAnchor,
  getAuthSession,
  getBackendUrl,
  getDemoReason,
  getFairness,
  getReleaseCodes,
  getSinglePaperSimilarity,
  getStatus,
  getTimelockDemo,
  isMockMode,
  markAuditDone,
  mockDebugFastForwardT0,
  recomputeAnalytics,
  resetSystem,
  saveAnchorRef,
  submitBeacon,
  switchToDemoMode,
} from '../services/api.js';
import { AuthGate } from '../components/AuthGate.jsx';
import { ByteMeter } from '../components/ByteMeter.jsx';
import { Countdown } from '../components/Countdown.jsx';
import { ErrorBanner } from '../components/ErrorBanner.jsx';
import { GlassCard } from '../components/GlassCard.jsx';
import { HashText } from '../components/HashText.jsx';
import { Modal } from '../components/Modal.jsx';
import { NavShell } from '../components/NavShell.jsx';
import { QuorumMeter } from '../components/QuorumMeter.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { StatePipeline } from '../components/StatePipeline.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

const FairnessCharts = lazy(() => import('../components/FairnessCharts.jsx'));

export default function HQDashboard() {
  const [status, setStatus] = useState(null);
  const [fairness, setFairness] = useState(null);
  const [difficulty, setDifficulty] = useState(null);
  const [similarity, setSimilarity] = useState(null);
  const [simProgress, setSimProgress] = useState(null);
  const [recomputingAnalytics, setRecomputingAnalytics] = useState(false);
  const [anchor, setAnchor] = useState(null);
  const [codes, setCodes] = useState(null);
  const [centerId, setCenterId] = useState(401);
  const [anchorUrl, setAnchorUrl] = useState('');
  const [closeExamResult, setCloseExamResult] = useState(null);
  const [setupFeedback, setSetupFeedback] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [hardResetOpen, setHardResetOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState('');
  const [snapshotMode, setSnapshotMode] = useState(false);
  const [authSession, setAuthSession] = useState(() => getAuthSession());
  const [smsCopied, setSmsCopied] = useState(false);
  const [demoMode, setDemoMode] = useState(() => isMockMode());
  const [demoReason, setDemoReason] = useState(() => getDemoReason());
  const [tunnelInput, setTunnelInput] = useState(() => getBackendUrl());
  const [backendBusy, setBackendBusy] = useState(false);

  // Time-lock verification state (rendered only when status.timelock === true)
  const [tlText, setTlText] = useState('ASTRA-DRAND-CHECK');
  const [tlDemo, setTlDemo] = useState(null);
  const [tlPollState, setTlPollState] = useState(null);
  const [beaconRound, setBeaconRound] = useState('');
  const [beaconSig, setBeaconSig] = useState('');

  const isAdmin = authSession.role === 'admin' && Boolean(authSession.token);

  const loadStaticData = useCallback(async ({ force = false } = {}) => {
    try {
      // The status call is tiny; it tells us which epoch's analytics to show, so the large
      // analytics payload is downloaded once per epoch instead of after every action.
      const live = await getStatus().catch(() => null);
      const [dashData, anchorData] = await Promise.all([
        getAnalyticsDashboard({ epoch: live?.epoch ?? null, force }).catch(() => null),
        getAnchor().catch(() => null),
      ]);
      if (dashData) {
        if (dashData.fairness) setFairness(dashData.fairness);
        if (dashData.difficulty) setDifficulty(dashData.difficulty);
        if (dashData.similarity) setSimilarity(dashData.similarity);
        if (dashData.progress) setSimProgress(dashData.progress);
      } else {
        const fairnessData = await getFairness().catch(() => null);
        if (fairnessData) setFairness(fairnessData);
      }
      if (anchorData) {
        setAnchor(anchorData);
        if (anchorData.external_ref) setAnchorUrl(anchorData.external_ref);
      }
    } catch (err) {
      setError(err);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    if (snapshotMode) return;
    try {
      const next = await getStatus();
      setStatus(next);
      setLoading(false);
    } catch (err) {
      setError(err);
      setLoading(false);
    }
  }, [snapshotMode]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (!cancelled) {
        await Promise.all([refreshStatus(), loadStaticData()]);
      }
    })();
    const syncBackendMode = () => {
      setDemoMode(isMockMode());
      setDemoReason(getDemoReason());
      setTunnelInput(getBackendUrl());
      refreshStatus();
      loadStaticData();
    };
    window.addEventListener('ghost:backend-mode', syncBackendMode);
    return () => {
      cancelled = true;
      window.removeEventListener('ghost:backend-mode', syncBackendMode);
    };
  }, [refreshStatus, loadStaticData]);

  // Poll GET /api/status every 2s only while tab is visible, and refresh immediately on return
  useEffect(() => {
    if (snapshotMode) return undefined;
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        refreshStatus();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshStatus();
      }
    }, 2000);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [refreshStatus, snapshotMode]);

  const statusEpoch = status?.epoch;

  const handleFetchCodes = useCallback(
    async (targetCenter = centerId) => {
      if (!statusEpoch) return;
      setActionBusy('codes');
      setError(null);
      try {
        const res = await getReleaseCodes(statusEpoch, targetCenter);
        setCodes(res);
      } catch (err) {
        setCodes(null);
        setError(err);
      } finally {
        setActionBusy('');
      }
    },
    [statusEpoch, centerId],
  );

  useEffect(() => {
    if (!(status?.tokens_ready && isAdmin && !codes && !snapshotMode)) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await getReleaseCodes(statusEpoch, centerId);
        if (!cancelled) setCodes(res);
      } catch {
        // User can retry via Fetch Codes button
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status?.tokens_ready, statusEpoch, isAdmin, codes, snapshotMode, centerId]);

  const handleHardReset = async () => {
    setHardResetOpen(false);
    setActionBusy('hard-reset');
    setError(null);
    setSetupFeedback(null);
    setCodes(null);
    setCloseExamResult(null);
    try {
      const res = await resetSystem('hard');
      setSetupFeedback(`Epoch ${res.epoch} initialized (${res.state}). 1,000 papers sealed & anchored.`);
      await Promise.all([refreshStatus(), loadStaticData()]);
    } catch (err) {
      setError(err);
    } finally {
      setActionBusy('');
    }
  };

  const handleSoftReset = async () => {
    setActionBusy('soft-reset');
    setError(null);
    setCodes(null);
    setCloseExamResult(null);
    try {
      const res = await resetSystem('soft');
      setSetupFeedback(`Soft reset complete — returned to ${res.state} (T0 preserved).`);
      await Promise.all([refreshStatus(), loadStaticData()]);
    } catch (err) {
      setError(err);
    } finally {
      setActionBusy('');
    }
  };

  const handleSaveAnchorRef = async (e) => {
    e.preventDefault();
    if (!anchorUrl.trim()) return;
    setActionBusy('anchor-ref');
    setError(null);
    try {
      const res = await saveAnchorRef(anchorUrl.trim());
      setAnchor((prev) => ({ ...(prev || {}), external_ref: res.external_ref }));
      setSetupFeedback('External Gist anchor URL saved.');
    } catch (err) {
      setError(err);
    } finally {
      setActionBusy('');
    }
  };

  const handleCloseExam = async () => {
    setActionBusy('close-exam');
    setError(null);
    try {
      const res = await closeExam();
      setCloseExamResult(res);
      await Promise.all([refreshStatus(), loadStaticData()]);
    } catch (err) {
      setError(err);
    } finally {
      setActionBusy('');
    }
  };

  const handleAuditDone = async () => {
    setActionBusy('audit-done');
    setError(null);
    try {
      await markAuditDone();
      await refreshStatus();
    } catch (err) {
      setError(err);
    } finally {
      setActionBusy('');
    }
  };

  const handleLoadSnapshot = async () => {
    setActionBusy('snapshot');
    setError(null);
    try {
      const res = await fetch('/snapshot/hq.json');
      if (!res.ok) throw new Error('Snapshot JSON not found at /snapshot/hq.json');
      const snap = await res.json();
      setStatus(snap.status);
      setFairness(snap.fairness);
      setAnchor(snap.anchor);
      setCodes(snap.codes || null);
      setSnapshotMode(true);
    } catch (err) {
      setError({ code: 'SNAPSHOT_ERROR', message: err.message });
    } finally {
      setActionBusy('');
    }
  };

  const handleCopySms = async () => {
    if (!codes?.sms) return;
    try {
      await navigator.clipboard.writeText(codes.sms);
      setSmsCopied(true);
      setTimeout(() => setSmsCopied(false), 1400);
    } catch {
      // Ignore clipboard unavailability
    }
  };

  const handleManualDemoToggle = () => {
    setError(null);
    setCodes(null);
    switchToDemoMode();
  };

  const handleConnectLive = async (e) => {
    if (e) e.preventDefault();
    setBackendBusy(true);
    setError(null);
    try {
      const res = await connectLiveBackend(tunnelInput);
      if (res.ok) {
        clearFallbackNotice();
        setCodes(null);
        setSetupFeedback('Connected to live backend server.');
        await Promise.all([refreshStatus(), loadStaticData()]);
      } else {
        setError(res.error);
      }
    } catch (err) {
      setError(err);
    } finally {
      setBackendBusy(false);
    }
  };

  const handleInspectPaper = useCallback(async (c, v) => {
    try {
      return await getSinglePaperSimilarity(c, v);
    } catch (err) {
      setError(err);
      return null;
    }
  }, []);

  const handleRecomputeAnalytics = useCallback(async () => {
    setRecomputingAnalytics(true);
    setError(null);
    try {
      await recomputeAnalytics();
      for (let i = 0; i < 20; i += 1) {
        const prog = await getAnalyticsProgress();
        setSimProgress(prog);
        if (prog.status === 'COMPLETE' || prog.status === 'UNAVAILABLE') break;
        await new Promise((r) => setTimeout(r, 150));
      }
      await loadStaticData({ force: true });
    } catch (err) {
      setError(err);
    } finally {
      setRecomputingAnalytics(false);
    }
  }, [loadStaticData]);

  const topMeta = (
    <div className="row-wrap">
      {snapshotMode && <StatusBadge label="SNAPSHOT (not live)" tone="amber" />}
      {status && (
        <>
          <StatusBadge label={`Epoch ${status.epoch}`} tone="cyan" />
          <StatusBadge label={status.state} pulse />
          <StatusBadge label={`v${status.active_version}`} tone="violet" />
          <Countdown t0={status.t0} serverTime={status.server_time} />
        </>
      )}
    </div>
  );

  return (
    <NavShell rightMeta={topMeta}>
      <div className="stack-lg reveal-stagger">
        {snapshotMode && (
          <div className="banner banner-warn">
            <div>
              <strong>SNAPSHOT (not live):</strong> Displaying static pre-computed data from{' '}
              <code>/snapshot/hq.json</code>.
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setSnapshotMode(false);
                refreshStatus();
                loadStaticData();
              }}
            >
              Exit snapshot
            </button>
          </div>
        )}

        <ErrorBanner error={error} onDismiss={() => setError(null)} />

        {setupFeedback && (
          <div className="banner banner-success">
            <div className="row-wrap">
              <CheckCircle2 size={17} />
              <span>{setupFeedback}</span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setSetupFeedback(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Header & Telemetry Bar */}
        <GlassCard
          eyebrow={<><b>01</b> // Mission telemetry · live poll 2 s</>}
          title="HQ Mission Control"
          className="hq-hero"
          subtitle={
            status?.timelock
              ? 'Time-lock active: drand beacon required at R0.'
              : 'Release gate: server clock (policy gate)'
          }
          icon={Activity}
          actions={
            <div className="row-wrap">
              {status && (
                <StatusBadge
                  label={status.timelock ? 'TIMELOCK ON' : 'TIMELOCK OFF'}
                  tone={status.timelock ? 'green' : 'amber'}
                />
              )}
              {isMockMode() && status?.state === 'QUORUM_ARMED' && (
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  onClick={() => {
                    mockDebugFastForwardT0();
                    refreshStatus();
                  }}
                >
                  Simulate T0 Reached
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={handleLoadSnapshot}
                disabled={actionBusy === 'snapshot'}
              >
                <Camera size={14} /> Load Snapshot
              </button>
            </div>
          }
        >
          {loading && !status ? (
            <Skeleton lines={2} height={24} />
          ) : (
            <div className="grid-kpis">
              <div className="kpi-box">
                <div className="kpi-label">Epoch / State</div>
                <div className="kpi-value font-mono">E{status?.epoch ?? '—'}</div>
                <div className="kpi-sub">{status?.state ?? '—'}</div>
              </div>
              <div className="kpi-box kpi-amber">
                <div className="kpi-label">Active Paper Version</div>
                <div className="kpi-value font-mono">v{status?.active_version ?? 1}</div>
                <div className="kpi-sub">
                  {status?.active_version === 2 ? 'Group B (Setters 21–40)' : 'Group A (Setters 1–20)'}
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Server Clock</div>
                <div className="kpi-value font-mono" style={{ fontSize: 26 }}>
                  {status?.server_time
                    ? new Date(status.server_time * 1000).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })
                    : '—'}
                </div>
                <div className="kpi-sub">
                  T0:{' '}
                  {status?.t0
                    ? new Date(status.t0 * 1000).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })
                    : '—'}
                </div>
              </div>
              <div className={`kpi-box ${status?.tokens_ready ? 'kpi-green' : ''}`.trim()}>
                <div className="kpi-label">Tokens & Archive</div>
                <div className="kpi-value" style={{ fontSize: 24 }}>
                  {status?.tokens_ready ? '500 Tokens Ready' : 'Tokens Sealed'}
                </div>
                <div className="kpi-sub">
                  Archive: {status?.archive_open ? 'OPEN (Forensics unlocked)' : 'SEALED'}
                </div>
              </div>
            </div>
          )}
          {status?.state && <StatePipeline currentState={status.state} />}
          {isAdmin && (
            <form
              onSubmit={handleConnectLive}
              className="row-between"
              style={{
                marginTop: 14,
                paddingTop: 12,
                borderTop: '1px solid var(--border-subtle)',
                gap: 10,
              }}
            >
              <div className="row-wrap">
                <StatusBadge
                  label={
                    demoMode
                      ? demoReason === 'offline'
                        ? 'Offline Auto-Fallback'
                        : 'Manual Demo Override'
                      : 'Live Backend Connected'
                  }
                  tone={demoMode ? 'amber' : 'green'}
                  pulse={!demoMode}
                />
                <button
                  type="button"
                  className={`btn btn-sm ${!demoMode ? 'btn-primary' : 'btn-ghost'}`}
                  disabled={backendBusy}
                  onClick={() => handleConnectLive()}
                >
                  Live Laptop
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${demoMode ? 'btn-amber' : 'btn-ghost'}`}
                  disabled={backendBusy}
                  onClick={handleManualDemoToggle}
                >
                  Demo Mode
                </button>
              </div>
              <div className="row-wrap" style={{ flex: '1 1 300px', justifyContent: 'flex-end' }}>
                <input
                  type="url"
                  className="input input-sm font-mono"
                  style={{ flex: '1 1 220px', maxWidth: 340 }}
                  placeholder="https://xxxx.trycloudflare.com"
                  aria-label="Live backend tunnel URL"
                  value={tunnelInput}
                  onChange={(e) => setTunnelInput(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn btn-sm btn-violet"
                  disabled={backendBusy}
                >
                  {backendBusy ? 'Connecting…' : 'Connect Live'}
                </button>
              </div>
            </form>
          )}
        </GlassCard>

        {!isAdmin && (
          <AuthGate
            requiredRole="admin"
            onAuthChange={(next) => setAuthSession(next)}
          />
        )}

        {/* Setup & Quorums */}
        <div className="grid-hud grid-hud-2 grid-hud-7-5">
          <GlassCard
            eyebrow={<><b>02</b> // Ceremony</>}
            title="Ceremony & Epoch Controls"
            subtitle="Generate 3,000-question bank, 1,000 balanced papers, Merkle tree & center cards"
            icon={DatabaseZap}
            interactive
          >
            <div className="stack-md">
              <div className="row-wrap">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!isAdmin || Boolean(actionBusy)}
                  onClick={() => setHardResetOpen(true)}
                >
                  {actionBusy === 'hard-reset' ? (
                    <>
                      <RefreshCw size={15} className="spin" /> Running setup (up to 120s)…
                    </>
                  ) : (
                    <>
                      <RefreshCw size={15} /> Hard reset (new epoch)
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!isAdmin || Boolean(actionBusy) || status?.state === 'INIT'}
                  onClick={handleSoftReset}
                  title={status?.state === 'INIT' ? 'Run Hard Reset first' : 'Reset approvals and keep T0'}
                >
                  <RotateCcw size={15} />
                  {actionBusy === 'soft-reset' ? 'Resetting…' : 'Soft reset'}
                </button>
              </div>

              {fairness?.constraints && (
                <div className="row-wrap">
                  <StatusBadge label={`${fairness.constraints.papers} Papers`} tone="green" />
                  <StatusBadge label={`${fairness.constraints.questions_per_paper} Q/Paper`} tone="cyan" />
                  <StatusBadge label={`${fairness.constraints.per_topic} / Topic`} tone="cyan" />
                  <StatusBadge
                    label={`Max ${fairness.constraints.max_per_setter_seen} / Setter (≤6)`}
                    tone={fairness.constraints.max_per_setter_seen <= 6 ? 'green' : 'red'}
                  />
                  <StatusBadge
                    label={fairness.constraints.groups_disjoint ? 'Groups Disjoint' : 'Overlap!'}
                    tone={fairness.constraints.groups_disjoint ? 'green' : 'red'}
                  />
                </div>
              )}

              <div className="row-between" style={{ fontSize: 13 }}>
                <span style={{ color: 'var(--text-muted)' }}>Anchored Root Fingerprint</span>
                <HashText value={anchor?.sign_fpr || anchor?.root} label="Sign" />
              </div>

              <form onSubmit={handleSaveAnchorRef} className="row-wrap" style={{ alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 220px' }}>
                  <label className="field-label" htmlFor="anchor-gist-url">
                    External Gist Anchor URL
                  </label>
                  <input
                    id="anchor-gist-url"
                    type="url"
                    className="input"
                    placeholder="https://gist.github.com/..."
                    value={anchorUrl}
                    onChange={(e) => setAnchorUrl(e.target.value)}
                    disabled={!isAdmin}
                  />
                </div>
                <button
                  type="submit"
                  className="btn btn-violet"
                  disabled={!isAdmin || actionBusy === 'anchor-ref'}
                >
                  <Link2 size={15} /> Save Gist URL
                </button>
              </form>

              <div className="row-wrap" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-amber"
                  disabled={!isAdmin || Boolean(actionBusy) || status?.state !== 'RELEASE_OPEN'}
                  onClick={handleCloseExam}
                  title={status?.state !== 'RELEASE_OPEN' ? 'Available once release is open' : 'Close exam and lock audit chain head'}
                >
                  <Lock size={15} /> Close exam
                </button>
                <button
                  type="button"
                  className="btn btn-success"
                  disabled={!isAdmin || Boolean(actionBusy) || status?.state !== 'EXAM_CLOSED'}
                  onClick={handleAuditDone}
                  title={status?.state !== 'EXAM_CLOSED' ? 'Available after exam is closed' : 'Finalize audit'}
                >
                  <CheckCircle2 size={15} /> Mark audit done
                </button>
                {anchor?.external_ref && (
                  <a
                    href={anchor.external_ref}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-sm btn-ghost"
                  >
                    Open Gist <ExternalLink size={13} />
                  </a>
                )}
              </div>

              {(closeExamResult?.chain_head ||
                ((status?.state === 'EXAM_CLOSED' || status?.state === 'AUDIT_DONE') &&
                  anchor?.chain_head)) && (
                <div className="banner banner-info">
                  <div className="stack-sm">
                    <strong>Exam closed — publish chain head to the Gist:</strong>
                    <HashText
                      value={closeExamResult?.chain_head || anchor?.chain_head}
                      label="chain_head"
                    />
                  </div>
                </div>
              )}
            </div>
          </GlassCard>

          <GlassCard
            eyebrow={<><b>03</b> // Quorum</>}
            title="Trustee Quorums (3-of-5 Shamir)"
            subtitle="Live counts across release arming, emergency v2 switch, and archive unlock"
            icon={ShieldAlert}
            interactive
          >
            <div className="stack-md">
              <QuorumMeter
                label="Release Quorum"
                count={status?.quorum?.release ?? 0}
                threshold={status?.threshold ?? 3}
                armedLabel={status?.tokens_ready ? 'TOKENS READY' : 'ARMED'}
                description={
                  status?.tokens_ready
                    ? 'All 500 center tokens and voice codes generated.'
                    : 'Collect 3 trustee shares to arm release at T0.'
                }
              />
              <QuorumMeter
                label="Emergency v2 Switch"
                count={status?.quorum?.switch ?? 0}
                threshold={status?.threshold ?? 3}
                armedLabel="v2 ACTIVE"
                description="Revokes Group A (v1) and activates Group B (v2) before release opens."
              />
              <QuorumMeter
                label="Archive Forensic Quorum"
                count={status?.quorum?.archive ?? 0}
                threshold={status?.threshold ?? 3}
                armedLabel="ARCHIVE OPEN"
                description="Unseals question bank and answer keys in RAM for leak attribution."
              />
            </div>
          </GlassCard>
        </div>

        {/* Release Codes & Byte Meter */}
        <GlassCard
          eyebrow={<><b>04</b> // Release codes</>}
          title="Center Release Codes (Offline & Online)"
          subtitle="QR / SMS (116 B, 155 chars) and Crockford Voice Code (4 groups of 9)"
          icon={QrCode}
          actions={
            <div className="row-wrap">
              {[
                { id: 401, label: '401 (Offline)' },
                { id: 1, label: '1 (Online)' },
                { id: 7, label: '7' },
                { id: 123, label: '123' },
              ].map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`btn btn-sm ${centerId === preset.id ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => {
                    setCenterId(preset.id);
                    if (isAdmin && status?.tokens_ready) handleFetchCodes(preset.id);
                  }}
                >
                  C{preset.label}
                </button>
              ))}
              <label htmlFor="center-select" className="font-mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Center #
              </label>
              <input
                id="center-select"
                type="number"
                min={1}
                max={500}
                className="input font-mono"
                style={{ width: 84, padding: '6px 10px' }}
                value={centerId}
                onChange={(e) => setCenterId(Number(e.target.value) || 401)}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!isAdmin || actionBusy === 'codes'}
                onClick={() => handleFetchCodes(centerId)}
              >
                {actionBusy === 'codes' ? 'Loading…' : 'Fetch Codes'}
              </button>
              <Link to={`/center/${centerId}`} className="btn btn-sm btn-ghost">
                Open /center/{centerId} →
              </Link>
            </div>
          }
        >
          {codes ? (
            <div className="grid-hud grid-hud-2" style={{ alignItems: 'center' }}>
              <div className="stack-md" style={{ alignItems: 'center', textAlign: 'center' }}>
                <div className="qr-frame">
                  <QRCodeSVG value={codes.token} size={240} level="M" />
                </div>
                <span className="badge badge-cyan font-mono">
                  Center {codes.center} · v{codes.version} · {codes.center > 400 ? 'OFFLINE MODE' : 'ONLINE MODE'}
                </span>
              </div>

              <div className="stack-md">
                <ByteMeter
                  bytes={codes.bytes}
                  limit={200}
                  chars={codes.chars}
                  label="Signed Release Token Budget"
                />

                <div>
                  <div className="row-between" style={{ marginBottom: 6 }}>
                    <span className="field-label" style={{ marginBottom: 0 }}>
                      SMS Payload ({codes.chars} chars + GP1 prefix)
                    </span>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={handleCopySms}>
                      <Copy size={13} /> {smsCopied ? 'Copied' : 'Copy SMS'}
                    </button>
                  </div>
                  <div className="code-block">{codes.sms}</div>
                </div>

                <div>
                  <span className="field-label">
                    Voice Backup Code ({codes.voice_chars || 36} chars · 4 groups of 9 with Luhn mod-32)
                  </span>
                  <div className="code-block" style={{ fontSize: 15, letterSpacing: '0.06em', color: 'var(--amber-bright)' }}>
                    {codes.voice}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="banner banner-info">
              <span>
                {status?.tokens_ready
                  ? 'Select a center (default 401 offline) and click "Fetch Codes" to render its QR, SMS, and voice code.'
                  : 'Codes become available once 3 release shares are collected and T0 is reached (RELEASE_OPEN).'}
              </span>
            </div>
          )}
        </GlassCard>

        {/* All Four 3D Analytical Visualizations (Sections A, B, C) */}
        <Suspense
          fallback={
            <GlassCard title="Loading 3D Analytical Models…">
              <Skeleton lines={5} height={24} />
            </GlassCard>
          }
        >
          <FairnessCharts
            fairness={fairness}
            difficulty={difficulty}
            similarity={similarity}
            progress={simProgress}
            activeVersion={status?.active_version || 1}
            isAdmin={isAdmin}
            onInspectPaper={handleInspectPaper}
            onRecompute={handleRecomputeAnalytics}
            recomputing={recomputingAnalytics}
          />
        </Suspense>

        {/* Time-Lock Verification Panel (rendered ONLY when status.timelock === true) */}
        {status?.timelock === true && (
          <GlassCard
            title="drand Time-Lock Verification"
            subtitle="Round-locked ciphertext verified only when drand beacon R0 arrives"
            icon={Timer}
          >
            <div className="stack-md">
              <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 240px' }}>
                  <label className="field-label" htmlFor="tl-text">
                    Verification payload (≤ 64 chars)
                  </label>
                  <input
                    id="tl-text"
                    maxLength={64}
                    className="input font-mono"
                    value={tlText}
                    onChange={(e) => setTlText(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-violet"
                  disabled={!isAdmin}
                  onClick={async () => {
                    try {
                      const created = await createTimelockDemo(tlText);
                      setTlDemo(created);
                      const poll = await getTimelockDemo(created.id);
                      setTlPollState(poll);
                    } catch (err) {
                      setError(err);
                    }
                  }}
                >
                  Lock for R0
                </button>
                {tlDemo && (
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      try {
                        setTlPollState(await getTimelockDemo(tlDemo.id));
                      } catch (err) {
                        setError(err);
                      }
                    }}
                  >
                    Check Beacon
                  </button>
                )}
              </div>

              {tlDemo && (
                <div className="banner banner-info">
                  <div>
                    Round <strong className="font-mono">{tlDemo.round}</strong> · Status:{' '}
                    <strong>{tlPollState?.status || 'locked'}</strong>{' '}
                    {tlPollState && !tlPollState.relay_has_beacon && (
                      <span>· Relay has no beacon for this round yet ({tlPollState.seconds_left}s left)</span>
                    )}
                    {tlPollState?.text && <span>· Unlocked: {tlPollState.text}</span>}
                  </div>
                </div>
              )}

              <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
                <div style={{ flex: '0 1 140px' }}>
                  <label className="field-label" htmlFor="beacon-round">
                    Beacon Round
                  </label>
                  <input
                    id="beacon-round"
                    className="input font-mono"
                    value={beaconRound}
                    onChange={(e) => setBeaconRound(e.target.value)}
                  />
                </div>
                <div style={{ flex: '1 1 240px' }}>
                  <label className="field-label" htmlFor="beacon-sig">
                    BLS Signature (hex)
                  </label>
                  <input
                    id="beacon-sig"
                    className="input font-mono"
                    value={beaconSig}
                    onChange={(e) => setBeaconSig(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={!isAdmin}
                  onClick={async () => {
                    try {
                      await submitBeacon(Number(beaconRound), beaconSig);
                      setSetupFeedback('Beacon accepted.');
                    } catch (err) {
                      setError(err);
                    }
                  }}
                >
                  Submit Beacon
                </button>
              </div>
            </div>
          </GlassCard>
        )}
      </div>

      {/* Hard Reset Confirmation Modal */}
      <Modal
        open={hardResetOpen}
        title="Confirm Hard Reset (New Epoch)"
        onClose={() => setHardResetOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setHardResetOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={handleHardReset}>
              <AlertTriangle size={15} /> Run Hard Reset
            </button>
          </>
        }
      >
        <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
          This creates a new epoch, regenerates 3,000 questions and 1,000 balanced papers,
          anchors a new Merkle root, and invalidates prior trustee and center cards.
        </p>
      </Modal>
    </NavShell>
  );
}
