import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Copy, ExternalLink, Lock, RefreshCw, RotateCcw } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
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
import { humanize } from '../lib/labels.js';
import { usePageTitle } from '../lib/usePageTitle.js';

const FairnessCharts = lazy(() => import('../components/FairnessCharts.jsx'));

const clock = (sec) =>
  sec ? new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–';

export default function HQDashboard() {
  usePageTitle('Console');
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
  const [smsCopied, setSmsCopied] = useState(false);

  // Time-lock check (shown only when the server runs with TIMELOCK on)
  const [tlText, setTlText] = useState('ASTRA-DRAND-CHECK');
  const [tlDemo, setTlDemo] = useState(null);
  const [tlPollState, setTlPollState] = useState(null);
  const [beaconRound, setBeaconRound] = useState('');
  const [beaconSig, setBeaconSig] = useState('');

  const session = getAuthSession();
  const isAdmin = session.role === 'admin' && Boolean(session.token);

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
    if (snapshotMode) return null;
    try {
      const next = await getStatus();
      setStatus(next);
      setLoading(false);
      return next;
    } catch (err) {
      setError(err);
      setLoading(false);
      return null;
    }
  }, [snapshotMode]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (cancelled) return;
      const first = await refreshStatus();
      // Fairness and anchor exist only once an epoch has been started.
      if (!cancelled && first?.epoch) await loadStaticData();
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshStatus, loadStaticData]);

  // Poll status every 2 s while the tab is visible; refresh at once when it becomes visible again.
  useEffect(() => {
    if (snapshotMode) return undefined;
    const onVis = () => {
      if (document.visibilityState === 'visible') refreshStatus();
    };
    document.addEventListener('visibilitychange', onVis);
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') refreshStatus();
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
        setCodes(await getReleaseCodes(statusEpoch, targetCenter));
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
        // The "Show codes" button retries.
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
      setSetupFeedback(`Epoch ${res.epoch} started. 1,000 papers are sealed and anchored.`);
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
      setSetupFeedback(`Approvals cleared. Stage is back to ${humanize(res.state).toLowerCase()}; release time unchanged.`);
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
      setSetupFeedback('Public anchor URL saved.');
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
      setCloseExamResult(await closeExam());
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
      if (!res.ok) throw new Error('No saved snapshot is available.');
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
      // Clipboard unavailable (permissions or insecure context): the text stays selectable.
    }
  };

  const topMeta = (
    <div className="row-wrap">
      {snapshotMode && <StatusBadge label="SNAPSHOT (not live)" tone="amber" />}
      {status && <Countdown t0={status.t0} serverTime={status.server_time} />}
    </div>
  );

  const busy = Boolean(actionBusy);
  const closed = status?.state === 'EXAM_CLOSED' || status?.state === 'AUDIT_DONE';
  const chainHead = closeExamResult?.chain_head || (closed ? anchor?.chain_head : null);

  return (
    <NavShell rightMeta={topMeta}>
      <header className="page-header">
        <div>
          <h1 className="page-title">Console</h1>
          <p className="page-desc">
            {status?.timelock
              ? 'Time-lock active: drand beacon required at R0.'
              : 'Release gate: server clock (policy gate)'}
          </p>
        </div>
        <div className="page-actions">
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
              Skip to release time
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={handleLoadSnapshot}
            disabled={actionBusy === 'snapshot'}
          >
            Load snapshot
          </button>
        </div>
      </header>

      {snapshotMode && (
        <div className="banner banner-warn row-between">
          <span>
            <strong>SNAPSHOT (not live).</strong> These figures are saved data, not the running system.
          </span>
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
        <div className="banner banner-success row-between" role="status">
          <span className="row-wrap">
            <CheckCircle2 size={16} aria-hidden="true" /> {setupFeedback}
          </span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setSetupFeedback(null)}>
            Dismiss
          </button>
        </div>
      )}

      <GlassCard title="Status">
        {loading && !status ? (
          <Skeleton lines={2} height={24} />
        ) : (
          <div className="stack-lg">
            <div className="grid-kpis">
              <div className="kpi-box">
                <div className="kpi-label">Stage</div>
                <div className="kpi-value">{status?.state ? humanize(status.state) : '–'}</div>
                <div className="kpi-sub">Epoch {status?.epoch ?? '–'}</div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Paper version</div>
                <div className="kpi-value">Version {status?.active_version ?? 1}</div>
                <div className="kpi-sub">{status?.active_version === 2 ? 'Setters 21–40' : 'Setters 1–20'}</div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Release time</div>
                <div className="kpi-value">{clock(status?.t0)}</div>
                <div className="kpi-sub">Server clock {clock(status?.server_time)}</div>
              </div>
              <div className={`kpi-box ${status?.tokens_ready ? 'kpi-green' : ''}`.trim()}>
                <div className="kpi-label">Center codes</div>
                <div className="kpi-value">{status?.tokens_ready ? 'Ready' : 'Sealed'}</div>
                <div className="kpi-sub">Archive {status?.archive_open ? 'open' : 'sealed'}</div>
              </div>
            </div>
            {status?.state && <StatePipeline currentState={status.state} />}
          </div>
        )}
      </GlassCard>

      <div className="grid-hud grid-hud-2 grid-hud-7-5">
        <GlassCard
          title="Exam setup"
          subtitle="A new epoch generates the question bank, 1,000 balanced papers and fresh trustee and center cards."
        >
          <div className="stack-md">
            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!isAdmin || busy}
                onClick={() => setHardResetOpen(true)}
              >
                {actionBusy === 'hard-reset' ? (
                  <>
                    <RefreshCw size={15} className="spin" aria-hidden="true" /> Starting new epoch…
                  </>
                ) : (
                  <>
                    <RefreshCw size={15} aria-hidden="true" /> Start new epoch
                  </>
                )}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!isAdmin || busy || status?.state === 'INIT'}
                onClick={handleSoftReset}
                title={status?.state === 'INIT' ? 'Start an epoch first' : 'Clear approvals and keep the release time'}
              >
                <RotateCcw size={15} aria-hidden="true" />
                {actionBusy === 'soft-reset' ? 'Clearing…' : 'Clear approvals'}
              </button>
            </div>

            <div className="row-between" style={{ fontSize: 13 }}>
              <span className="muted">Signing key fingerprint</span>
              <HashText value={anchor?.sign_fpr || anchor?.root} label="Fingerprint" />
            </div>

            <form onSubmit={handleSaveAnchorRef} className="row-wrap" style={{ alignItems: 'flex-end' }}>
              <div style={{ flex: '1 1 220px' }}>
                <label className="field-label" htmlFor="anchor-gist-url">
                  Public anchor URL
                </label>
                <input
                  id="anchor-gist-url"
                  type="url"
                  className="input"
                  placeholder="https://gist.github.com/…"
                  value={anchorUrl}
                  onChange={(e) => setAnchorUrl(e.target.value)}
                  disabled={!isAdmin}
                />
              </div>
              <button type="submit" className="btn" disabled={!isAdmin || actionBusy === 'anchor-ref' || !anchorUrl.trim()}>
                Save URL
              </button>
            </form>

            <hr className="divider" />

            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-amber"
                disabled={!isAdmin || busy || status?.state !== 'RELEASE_OPEN'}
                onClick={handleCloseExam}
                title={status?.state !== 'RELEASE_OPEN' ? 'Available once the release is open' : 'Close the exam and lock the audit chain'}
              >
                <Lock size={15} aria-hidden="true" /> Close exam
              </button>
              <button
                type="button"
                className="btn btn-success"
                disabled={!isAdmin || busy || status?.state !== 'EXAM_CLOSED'}
                onClick={handleAuditDone}
                title={status?.state !== 'EXAM_CLOSED' ? 'Available after the exam is closed' : 'Finish the audit'}
              >
                <CheckCircle2 size={15} aria-hidden="true" /> Mark audit done
              </button>
              {anchor?.external_ref && (
                <a href={anchor.external_ref} target="_blank" rel="noreferrer" className="btn btn-sm btn-ghost">
                  Open anchor <ExternalLink size={13} aria-hidden="true" />
                </a>
              )}
            </div>

            {chainHead && (
              <div className="banner banner-info stack-sm">
                <span>Exam closed. Publish this chain head at the public anchor URL:</span>
                <HashText value={chainHead} label="Chain head" />
              </div>
            )}
          </div>
        </GlassCard>

        <GlassCard title="Trustee approvals" subtitle="Each action needs 3 of the 5 trustees.">
          <div className="stack-md">
            <QuorumMeter
              label="Release"
              count={status?.quorum?.release ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel={status?.tokens_ready ? 'Codes ready' : 'Armed'}
              description={
                status?.tokens_ready
                  ? 'Codes are ready for all 500 centers.'
                  : 'Opens at the release time once 3 trustees approve.'
              }
            />
            <QuorumMeter
              label="Switch to version 2"
              count={status?.quorum?.switch ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel="Version 2 active"
              description="Revokes version 1 and activates the backup papers before release."
            />
            <QuorumMeter
              label="Open archive"
              count={status?.quorum?.archive ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel="Archive open"
              description="Unseals the question bank in memory for leak tracing."
            />
          </div>
        </GlassCard>
      </div>

      <GlassCard
        title="Release codes"
        subtitle="QR, SMS and voice codes for one exam center."
        actions={
          <form
            className="row-wrap"
            onSubmit={(e) => {
              e.preventDefault();
              handleFetchCodes(centerId);
            }}
          >
            <label htmlFor="center-select" className="muted" style={{ fontSize: 13 }}>
              Center
            </label>
            <input
              id="center-select"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              className="input tabular"
              style={{ width: 84 }}
              value={centerId}
              onChange={(e) => setCenterId(Number(e.target.value) || 401)}
            />
            <button type="submit" className="btn btn-sm" disabled={!isAdmin || actionBusy === 'codes' || !status?.tokens_ready}>
              {actionBusy === 'codes' ? 'Loading…' : 'Show codes'}
            </button>
            <Link to={`/center/${centerId}`} className="btn btn-sm btn-ghost">
              Open center app <ExternalLink size={13} aria-hidden="true" />
            </Link>
          </form>
        }
      >
        {codes ? (
          <div className="grid-hud grid-hud-2" style={{ alignItems: 'center' }}>
            <div className="stack-md" style={{ alignItems: 'center', textAlign: 'center' }}>
              <div className="qr-frame">
                <QRCodeSVG value={codes.token} size={232} level="M" title={`Release code for center ${codes.center}`} />
              </div>
              <span className="badge">
                Center {codes.center} · version {codes.version} · {codes.center > 400 ? 'offline' : 'online'}
              </span>
            </div>

            <div className="stack-md">
              <ByteMeter bytes={codes.bytes} limit={200} chars={codes.chars} label="Signed token size" />

              <div>
                <div className="row-between" style={{ marginBottom: 6 }}>
                  <span className="field-label" style={{ marginBottom: 0 }}>
                    SMS text
                  </span>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={handleCopySms}>
                    <Copy size={13} aria-hidden="true" /> {smsCopied ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div className="code-block">{codes.sms}</div>
              </div>

              <div>
                <span className="field-label">Voice code</span>
                <div className="code-block code-block-voice">{codes.voice}</div>
                <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>
                  Read out in four groups of nine if the center cannot receive the SMS.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {status?.tokens_ready
              ? 'Choose a center to show its codes.'
              : 'Codes are generated once 3 trustees approve the release and the release time is reached.'}
          </p>
        )}
      </GlassCard>

      <Suspense
        fallback={
          <GlassCard title="Fairness">
            <Skeleton lines={4} height={24} />
          </GlassCard>
        }
      >
        <FairnessCharts fairness={fairness} activeVersion={status?.active_version || 1} />
      </Suspense>

      {status?.timelock === true && (
        <GlassCard
          title="Time-lock check"
          subtitle="Encrypt a short text to a future drand round. It opens only after that round's beacon is published."
        >
          <div className="stack-md">
            <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
              <div style={{ flex: '1 1 240px' }}>
                <label className="field-label" htmlFor="tl-text">
                  Text to lock
                </label>
                <input
                  id="tl-text"
                  maxLength={64}
                  className="input"
                  value={tlText}
                  onChange={(e) => setTlText(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn"
                disabled={!isAdmin}
                onClick={async () => {
                  try {
                    const created = await createTimelockDemo(tlText);
                    setTlDemo(created);
                    setTlPollState(await getTimelockDemo(created.id));
                  } catch (err) {
                    setError(err);
                  }
                }}
              >
                Lock to round
              </button>
              {tlDemo && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={async () => {
                    try {
                      setTlPollState(await getTimelockDemo(tlDemo.id));
                    } catch (err) {
                      setError(err);
                    }
                  }}
                >
                  Check beacon
                </button>
              )}
            </div>

            {tlDemo && (
              <div className="banner banner-info">
                Round <strong className="tabular">{tlDemo.round}</strong> · {tlPollState?.status || 'locked'}
                {tlPollState && !tlPollState.relay_has_beacon && ` · beacon not published yet (${tlPollState.seconds_left}s left)`}
                {tlPollState?.text && ` · opened: ${tlPollState.text}`}
              </div>
            )}

            <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
              <div style={{ flex: '0 1 140px' }}>
                <label className="field-label" htmlFor="beacon-round">
                  Round
                </label>
                <input
                  id="beacon-round"
                  inputMode="numeric"
                  className="input tabular"
                  value={beaconRound}
                  onChange={(e) => setBeaconRound(e.target.value)}
                />
              </div>
              <div style={{ flex: '1 1 240px' }}>
                <label className="field-label" htmlFor="beacon-sig">
                  Signature (hex)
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
                disabled={!isAdmin || !beaconRound || !beaconSig}
                onClick={async () => {
                  try {
                    await submitBeacon(Number(beaconRound), beaconSig);
                    setSetupFeedback('Beacon accepted.');
                  } catch (err) {
                    setError(err);
                  }
                }}
              >
                Submit beacon
              </button>
            </div>
          </div>
        </GlassCard>
      )}

      <Modal
        open={hardResetOpen}
        title="Start a new epoch?"
        onClose={() => setHardResetOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setHardResetOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={handleHardReset}>
              <AlertTriangle size={15} aria-hidden="true" /> Start new epoch
            </button>
          </>
        }
      >
        <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
          This regenerates the 3,000-question bank and 1,000 papers, anchors a new Merkle root and invalidates every
          existing trustee and center card. It can take up to a minute.
        </p>
      </Modal>
    </NavShell>
  );
}
