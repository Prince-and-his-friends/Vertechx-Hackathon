import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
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
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  closeExam,
  createTimelockDemo,
  getAnchor,
  getAuthSession,
  getFairness,
  getReleaseCodes,
  getStatus,
  getTimelockDemo,
  isMockMode,
  markAuditDone,
  mockDebugFastForwardT0,
  resetSystem,
  saveAnchorRef,
  submitBeacon,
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

export default function HQDashboard() {
  const [status, setStatus] = useState(null);
  const [fairness, setFairness] = useState(null);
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

  // P2 Time-lock demo state (rendered only when status.timelock === true)
  const [tlText, setTlText] = useState('ASTRA-DRAND-CHECK');
  const [tlDemo, setTlDemo] = useState(null);
  const [tlPollState, setTlPollState] = useState(null);
  const [beaconRound, setBeaconRound] = useState('');
  const [beaconSig, setBeaconSig] = useState('');

  const isAdmin = authSession.role === 'admin' && Boolean(authSession.token);

  const loadStaticData = useCallback(async () => {
    try {
      const [fairnessData, anchorData] = await Promise.all([
        getFairness().catch(() => null),
        getAnchor().catch(() => null),
      ]);
      if (fairnessData) setFairness(fairnessData);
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
    return () => {
      cancelled = true;
    };
  }, [refreshStatus, loadStaticData]);

  // Poll GET /api/status every 2s only while tab is visible
  useEffect(() => {
    if (snapshotMode) return undefined;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshStatus();
      }
    }, 2000);
    return () => clearInterval(id);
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
      await refreshStatus();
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

  // Memoized Recharts datasets
  const irtChartData = useMemo(() => {
    const v1 = fairness?.versions?.['1']?.theta;
    const v2 = fairness?.versions?.['2']?.theta;
    if (!v1) return [];
    return ['-1', '0', '1'].map((theta) => ({
      theta: `θ = ${theta}`,
      v1Min: v1[theta]?.min ?? 0,
      v1Max: v1[theta]?.max ?? 0,
      v1Spread: v1[theta]?.spread ?? 0,
      v2Min: v2?.[theta]?.min ?? 0,
      v2Max: v2?.[theta]?.max ?? 0,
      v2Spread: v2?.[theta]?.spread ?? 0,
    }));
  }, [fairness]);

  const maxSpread = useMemo(() => {
    const spreads = irtChartData.flatMap((d) => [d.v1Spread, d.v2Spread]);
    return spreads.length ? Math.max(...spreads) : 0;
  }, [irtChartData]);

  const setterChartData = useMemo(() => {
    const list = fairness?.setter_exposure?.[String(status?.active_version || 1)] || [];
    return list.map((item) => ({
      setter: `S${item.setter}`,
      max: item.max_in_any_paper,
    }));
  }, [fairness, status?.active_version]);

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
      <div className="stack-lg">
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
          title="HQ Mission Control"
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
                  Demo: Simulate T0 Reached
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={handleLoadSnapshot}
                disabled={actionBusy === 'snapshot'}
              >
                <Camera size={14} /> Load pre-computed snapshot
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
              <div className="kpi-box">
                <div className="kpi-label">Active Paper Version</div>
                <div className="kpi-value font-mono">v{status?.active_version ?? 1}</div>
                <div className="kpi-sub">
                  {status?.active_version === 2 ? 'Group B (Setters 21–40)' : 'Group A (Setters 1–20)'}
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Server Clock</div>
                <div className="kpi-value font-mono" style={{ fontSize: 18 }}>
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
              <div className="kpi-box">
                <div className="kpi-label">Tokens & Archive</div>
                <div className="kpi-value" style={{ fontSize: 18 }}>
                  {status?.tokens_ready ? '500 Tokens Ready' : 'Tokens Sealed'}
                </div>
                <div className="kpi-sub">
                  Archive: {status?.archive_open ? 'OPEN (Forensics unlocked)' : 'SEALED'}
                </div>
              </div>
            </div>
          )}
          {status?.state && <StatePipeline currentState={status.state} />}
        </GlassCard>

        {!isAdmin && (
          <AuthGate
            requiredRole="admin"
            onAuthChange={(next) => setAuthSession(next)}
          />
        )}

        {/* Setup & Quorums */}
        <div className="grid-hud grid-hud-2">
          <GlassCard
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
                  disabled={!isAdmin || Boolean(actionBusy)}
                  onClick={handleSoftReset}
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
                  disabled={!isAdmin || Boolean(actionBusy)}
                  onClick={handleCloseExam}
                >
                  <Lock size={15} /> Close exam
                </button>
                <button
                  type="button"
                  className="btn btn-success"
                  disabled={!isAdmin || Boolean(actionBusy)}
                  onClick={handleAuditDone}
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

              {closeExamResult?.chain_head && (
                <div className="banner banner-info">
                  <div className="stack-sm">
                    <strong>Exam closed — publish chain head to the Gist:</strong>
                    <HashText value={closeExamResult.chain_head} label="chain_head" />
                  </div>
                </div>
              )}
            </div>
          </GlassCard>

          <GlassCard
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
          title="Center Release Codes (Offline & Online)"
          subtitle="QR / SMS (116 B, 155 chars) and Crockford Voice Code (4 groups of 9)"
          icon={QrCode}
          actions={
            <div className="row-wrap">
              <label htmlFor="center-select" className="font-mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Center #
              </label>
              <input
                id="center-select"
                type="number"
                min={1}
                max={500}
                className="input font-mono"
                style={{ width: 92, padding: '6px 10px' }}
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
            </div>
          }
        >
          {codes ? (
            <div className="grid-hud grid-hud-2" style={{ alignItems: 'center' }}>
              <div className="stack-md" style={{ alignItems: 'center', textAlign: 'center' }}>
                <div className="qr-frame">
                  <QRCodeSVG value={codes.token} size={208} level="M" />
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

        {/* Fairness & Setter Exposure Charts */}
        <div className="grid-hud grid-hud-2">
          <GlassCard
            title="IRT Difficulty Balance (θ = −1, 0, +1)"
            subtitle="Expected score min/max across 1,000 papers vs ≤ 0.5 spread target"
            icon={BarChart3}
            actions={
              <div className="row-wrap">
                <StatusBadge
                  label={`Max Spread: ${maxSpread.toFixed(2)} (≤ 0.50)`}
                  tone={maxSpread <= 0.5 ? 'green' : 'red'}
                />
                {fairness?.sensitivity && (
                  <StatusBadge
                    label={`Sensitivity: ${Math.max(
                      ...Object.values(fairness.sensitivity.worst || {}),
                    ).toFixed(2)} (${fairness.sensitivity.runs} runs)`}
                    tone="violet"
                  />
                )}
              </div>
            }
          >
            {irtChartData.length > 0 ? (
              <div className="stack-md">
                <div style={{ width: '100%', height: 220 }}>
                  <ResponsiveContainer>
                    <LineChart data={irtChartData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                      <CartesianGrid stroke="rgba(56,189,248,0.12)" strokeDasharray="3 3" />
                      <XAxis dataKey="theta" stroke="#94a3b8" fontSize={12} />
                      <YAxis stroke="#94a3b8" fontSize={12} domain={['auto', 'auto']} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0b1120',
                          border: '1px solid rgba(34,211,238,0.4)',
                          borderRadius: 10,
                          fontSize: 12,
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Line type="monotone" dataKey="v1Min" name="v1 Min" stroke="#22d3ee" strokeWidth={2} />
                      <Line type="monotone" dataKey="v1Max" name="v1 Max" stroke="#38bdf8" strokeWidth={2} strokeDasharray="4 2" />
                      <Line type="monotone" dataKey="v2Min" name="v2 Min" stroke="#8b5cf6" strokeWidth={2} />
                      <Line type="monotone" dataKey="v2Max" name="v2 Max" stroke="#fbbf24" strokeWidth={2} strokeDasharray="4 2" />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <div className="table-wrap">
                  <table className="hud-table">
                    <thead>
                      <tr>
                        <th>Ability</th>
                        <th>v1 Range</th>
                        <th>v1 Spread</th>
                        <th>v2 Range</th>
                        <th>v2 Spread</th>
                      </tr>
                    </thead>
                    <tbody>
                      {irtChartData.map((row) => (
                        <tr key={row.theta}>
                          <td className="font-mono">{row.theta}</td>
                          <td className="font-mono">{row.v1Min.toFixed(2)}–{row.v1Max.toFixed(2)}</td>
                          <td className="font-mono" style={{ color: row.v1Spread <= 0.5 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                            {row.v1Spread.toFixed(2)}
                          </td>
                          <td className="font-mono">{row.v2Min.toFixed(2)}–{row.v2Max.toFixed(2)}</td>
                          <td className="font-mono" style={{ color: row.v2Spread <= 0.5 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                            {row.v2Spread.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <Skeleton lines={4} height={24} />
            )}
          </GlassCard>

          <GlassCard
            title={`Setter Exposure (Active v${status?.active_version || 1})`}
            subtitle="Maximum questions contributed by any setter to a single paper (hard cap = 6)"
            icon={BarChart3}
          >
            {setterChartData.length > 0 ? (
              <div style={{ width: '100%', height: 260 }}>
                <ResponsiveContainer>
                  <BarChart data={setterChartData} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid stroke="rgba(56,189,248,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="setter" stroke="#94a3b8" fontSize={11} />
                    <YAxis stroke="#94a3b8" fontSize={12} domain={[0, 8]} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0b1120',
                        border: '1px solid rgba(34,211,238,0.4)',
                        borderRadius: 10,
                        fontSize: 12,
                      }}
                    />
                    <ReferenceLine
                      y={6}
                      stroke="#ef4444"
                      strokeDasharray="4 4"
                      label={{ value: 'Cap = 6', fill: '#fca5a5', fontSize: 11, position: 'insideTopRight' }}
                    />
                    <Bar dataKey="max" name="Max Q/Paper" fill="#22d3ee" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <Skeleton lines={4} height={24} />
            )}
          </GlassCard>
        </div>

        {/* P2 Time-Lock Demo Panel (rendered ONLY when status.timelock === true) */}
        {status?.timelock === true && (
          <GlassCard
            title="drand Time-Lock Encryption Demo (P2)"
            subtitle="Demonstrates round-locked ciphertext opening only after drand beacon R0 arrives"
            icon={Timer}
          >
            <div className="stack-md">
              <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 240px' }}>
                  <label className="field-label" htmlFor="tl-text">
                    Demo secret text (≤ 64 chars)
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
          This creates a brand-new epoch, regenerates 3,000 questions and 1,000 balanced papers,
          anchors a new Merkle root, and invalidates all previous trustee and center cards. Setup
          may take tens of seconds.
        </p>
      </Modal>
    </NavShell>
  );
}
