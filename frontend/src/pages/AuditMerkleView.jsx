import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Anchor,
  Camera,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  ScrollText,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  getAnchor,
  getAuditLog,
  getAuthSession,
  getMerkleProof,
  isMockMode,
  verifyAuditChain,
} from '../services/api.js';
import { verifyRootSig } from '../lib/webcrypto.js';
import { AuthGate } from '../components/AuthGate.jsx';
import { ErrorBanner } from '../components/ErrorBanner.jsx';
import { GlassCard } from '../components/GlassCard.jsx';
import { HashText } from '../components/HashText.jsx';
import { NavShell } from '../components/NavShell.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

export default function AuditMerkleView() {
  const [anchor, setAnchor] = useState(null);
  const [center, setCenter] = useState(1);
  const [version, setVersion] = useState(1);
  const [proof, setProof] = useState(null);
  const [auditLog, setAuditLog] = useState(null);
  const [verifyResult, setVerifyResult] = useState(null);
  const [error, setError] = useState(null);
  const [busyProof, setBusyProof] = useState(false);
  const [busyVerify, setBusyVerify] = useState(false);
  const [snapshotMode, setSnapshotMode] = useState(false);
  const [authSession, setAuthSession] = useState(() => getAuthSession());

  const hasAnalyst =
    Boolean(authSession.token) &&
    (authSession.role === 'analyst' || authSession.role === 'admin');

  const rootSigValid = useMemo(() => {
    if (!anchor?.root || !anchor?.root_sig || !anchor?.sign_pub || snapshotMode || isMockMode()) {
      return null;
    }
    try {
      return verifyRootSig({
        rootHex: anchor.root,
        epoch: anchor.epoch,
        sigB64: anchor.root_sig,
        signPubB64: anchor.sign_pub,
      });
    } catch {
      return null;
    }
  }, [anchor, snapshotMode]);

  const fetchProof = useCallback(async (c = center, v = version) => {
    setBusyProof(true);
    setError(null);
    try {
      const res = await getMerkleProof(c, v);
      setProof(res);
    } catch (err) {
      setError(err);
    } finally {
      setBusyProof(false);
    }
  }, [center, version]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [a, p] = await Promise.all([getAnchor(), getMerkleProof(1, 1)]);
        if (!cancelled) {
          setAnchor(a);
          setProof(p);
        }
      } catch (err) {
        if (!cancelled) setError(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hasAnalyst) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const data = await getAuditLog(200);
        if (!cancelled) setAuditLog(data);
      } catch {
        // Ignore if auth missing
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hasAnalyst]);

  const refreshAudit = useCallback(async () => {
    if (!hasAnalyst) return;
    try {
      const data = await getAuditLog(200);
      setAuditLog(data);
    } catch (err) {
      setError(err);
    }
  }, [hasAnalyst]);

  const handleVerifyChain = async () => {
    setBusyVerify(true);
    setError(null);
    try {
      const res = await verifyAuditChain();
      setVerifyResult(res);
    } catch (err) {
      setError(err);
    } finally {
      setBusyVerify(false);
    }
  };

  const handleLoadSnapshot = async () => {
    setError(null);
    try {
      const res = await fetch('/snapshot/audit.json');
      if (!res.ok) throw new Error('Snapshot JSON not found at /snapshot/audit.json');
      const snap = await res.json();
      setAnchor(snap.anchor);
      setProof(snap.proof);
      setAuditLog(snap.audit);
      setVerifyResult(snap.verify);
      setSnapshotMode(true);
    } catch (err) {
      setError({ code: 'SNAPSHOT_ERROR', message: err.message });
    }
  };

  return (
    <NavShell
      rightMeta={
        <div className="row-wrap">
          {snapshotMode && <StatusBadge label="SNAPSHOT (not live)" tone="amber" />}
          {anchor && (
            <>
              <StatusBadge label={`Epoch ${anchor.epoch}`} tone="cyan" />
              <StatusBadge label={`R0: ${anchor.r0}`} tone="violet" />
            </>
          )}
        </div>
      }
    >
      <div className="stack-lg">
        {snapshotMode && (
          <div className="banner banner-warn">
            <div>
              <strong>SNAPSHOT (not live):</strong> Displaying static pre-computed anchor &amp; audit data from{' '}
              <code>/snapshot/audit.json</code>.
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                setSnapshotMode(false);
                setVerifyResult(null);
                try {
                  const [a, p] = await Promise.all([getAnchor(), getMerkleProof(center, version)]);
                  setAnchor(a);
                  setProof(p);
                } catch (err) {
                  setError(err);
                }
                if (hasAnalyst) refreshAudit();
              }}
            >
              Exit snapshot
            </button>
          </div>
        )}

        <ErrorBanner error={error} onDismiss={() => setError(null)} />

        {/* Anchor & External Gist Comparison */}
        <GlassCard
          title="Cryptographic Anchor & Key Fingerprints"
          subtitle="Compare these 4-group fingerprints and root directly against the published Gist"
          icon={Anchor}
          actions={
            <div className="row-wrap">
              {rootSigValid !== null && (
                <StatusBadge
                  label={rootSigValid ? 'Root Sig Valid (Ed25519)' : 'Root Sig Invalid'}
                  tone={rootSigValid ? 'green' : 'red'}
                />
              )}
              <button type="button" className="btn btn-sm btn-ghost" onClick={handleLoadSnapshot}>
                <Camera size={14} /> Load pre-computed snapshot
              </button>
              {anchor?.external_ref ? (
                <a
                  href={anchor.external_ref}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-sm btn-primary"
                >
                  Open Public Gist <ExternalLink size={13} />
                </a>
              ) : null}
            </div>
          }
        >
          {anchor ? (
            <div className="grid-kpis">
              <div className="kpi-box">
                <div className="kpi-label">Merkle Root (1,024 leaves)</div>
                <div style={{ marginTop: 6 }}>
                  <HashText value={anchor.root} />
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">SignKey Fingerprint</div>
                <div className="font-mono" style={{ marginTop: 8, fontSize: 15, color: 'var(--cyan)' }}>
                  {anchor.sign_fpr}
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">AuditKey Fingerprint</div>
                <div className="font-mono" style={{ marginTop: 8, fontSize: 15, color: 'var(--violet)' }}>
                  {anchor.audit_fpr}
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Chain Head</div>
                <div style={{ marginTop: 6 }}>
                  <HashText value={anchor.chain_head} />
                </div>
              </div>
              <div className="kpi-box">
                <div className="kpi-label">Root Signature (SignKey)</div>
                <div style={{ marginTop: 6 }}>
                  <HashText value={anchor.root_sig} />
                </div>
              </div>
            </div>
          ) : (
            <Skeleton lines={2} height={24} />
          )}
        </GlassCard>

        {/* 10-Level Merkle Proof Visualizer */}
        <GlassCard
          title="10-Level Merkle Proof Visualizer"
          subtitle="Bottom-up sibling path from leaf(epoch, c, v) to the anchored Merkle root"
          icon={GitBranch}
          actions={
            <div className="row-wrap">
              {[
                { c: 1, v: 1, label: 'C1 v1' },
                { c: 7, v: 1, label: 'C7 v1' },
                { c: 401, v: 1, label: 'C401 v1' },
                { c: 1, v: 2, label: 'C1 v2' },
              ].map((q) => (
                <button
                  key={q.label}
                  type="button"
                  className={`btn btn-sm ${center === q.c && version === q.v ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => {
                    setCenter(q.c);
                    setVersion(q.v);
                    fetchProof(q.c, q.v);
                  }}
                >
                  {q.label}
                </button>
              ))}
              <input
                type="number"
                min={1}
                max={500}
                className="input font-mono"
                style={{ width: 84, padding: '6px 10px' }}
                value={center}
                onChange={(e) => setCenter(Number(e.target.value) || 1)}
                aria-label="Center ID"
              />
              <select
                className="select font-mono"
                style={{ width: 84, padding: '6px 10px' }}
                value={version}
                onChange={(e) => setVersion(Number(e.target.value))}
                aria-label="Paper Version"
              >
                <option value={1}>v1</option>
                <option value={2}>v2</option>
              </select>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busyProof}
                onClick={() => fetchProof(center, version)}
              >
                {busyProof ? 'Loading…' : 'Inspect Proof'}
              </button>
            </div>
          }
        >
          {proof ? (
            <div className="stack-md">
              <div className="row-between">
                <div className="row-wrap">
                  <StatusBadge
                    label={proof.ok ? 'Proof Verified' : 'Integrity Mismatch'}
                    tone={proof.ok ? 'green' : 'red'}
                  />
                  <span className="font-mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Leaf Index #{proof.index} (Center {proof.center}, v{proof.version})
                  </span>
                </div>
                <HashText value={proof.leaf} label="Leaf" />
              </div>

              <div className="stack-sm">
                {(proof.proof || []).map((sib, level) => {
                  const side = ((proof.index >> level) & 1) === 0 ? 'Right sibling' : 'Left sibling';
                  return (
                    <div
                      key={level}
                      className={`merkle-step ${proof.ok ? 'ok' : 'bad'}`}
                    >
                      <div className="row-wrap">
                        {proof.ok ? (
                          <CheckCircle2 size={15} style={{ color: 'var(--green)' }} />
                        ) : (
                          <XCircle size={15} style={{ color: 'var(--red)' }} />
                        )}
                        <span className="font-mono" style={{ fontSize: 12, fontWeight: 700 }}>
                          Level {level}
                        </span>
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>({side})</span>
                      </div>
                      <HashText value={sib} />
                    </div>
                  );
                })}
                <div className={`merkle-step ${proof.ok ? 'ok' : 'bad'}`}>
                  <div className="row-wrap">
                    {proof.ok ? (
                      <CheckCircle2 size={15} style={{ color: 'var(--green)' }} />
                    ) : (
                      <XCircle size={15} style={{ color: 'var(--red)' }} />
                    )}
                    <span className="font-mono" style={{ fontSize: 12, fontWeight: 700, color: 'var(--cyan)' }}>
                      Anchored Root
                    </span>
                  </div>
                  <HashText value={proof.root} />
                </div>
              </div>
            </div>
          ) : (
            <Skeleton lines={5} height={22} />
          )}
        </GlassCard>

        {!hasAnalyst && (
          <AuthGate
            requiredRole="analyst"
            onAuthChange={(next) => setAuthSession(next)}
          />
        )}

        {/* Hash-Chained Audit Ledger */}
        <GlassCard
          title="Audit Chain & Checkpoints"
          subtitle="SHA-256 linked audit ledger with Ed25519 AuditKey checkpoints"
          icon={ScrollText}
          actions={
            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-sm"
                disabled={!hasAnalyst}
                onClick={refreshAudit}
              >
                Refresh log
              </button>
              <button
                type="button"
                className="btn btn-success btn-sm"
                disabled={!hasAnalyst || busyVerify}
                onClick={handleVerifyChain}
              >
                <ShieldCheck size={14} /> {busyVerify ? 'Verifying…' : 'Verify chain'}
              </button>
            </div>
          }
        >
          <div className="stack-md">
            {verifyResult && (
              <div className={`banner ${verifyResult.ok ? 'banner-success' : 'banner-error'}`}>
                {verifyResult.ok ? (
                  <span>
                    <strong>Chain verified:</strong> {verifyResult.length} entries checked;{' '}
                    {verifyResult.checkpoints} checkpoints{' '}
                    {verifyResult.checkpoints_ok ? 'valid' : 'INVALID'}.
                  </span>
                ) : (
                  <span>
                    <strong>Chain broken at ID #{verifyResult.first_bad_id}:</strong>{' '}
                    {verifyResult.reason}
                  </span>
                )}
              </div>
            )}

            {auditLog ? (
              <div className="table-wrap">
                <table className="hud-table">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Time</th>
                      <th>Event</th>
                      <th>Checkpoint</th>
                      <th>Hash</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(auditLog.entries || []).slice().reverse().map((entry) => (
                      <tr key={entry.id}>
                        <td className="font-mono">#{entry.id}</td>
                        <td className="font-mono">
                          {new Date(entry.ts * 1000).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </td>
                        <td>
                          <strong>{entry.type}</strong>
                          <div className="font-mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            {JSON.stringify(entry.data)}
                          </div>
                        </td>
                        <td>
                          {entry.checkpoint ? (
                            <StatusBadge label="Signed Ckpt" tone="violet" />
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>—</span>
                          )}
                        </td>
                        <td>
                          <HashText value={entry.hash} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                Sign in as an analyst or admin to inspect the live audit chain.
              </p>
            )}
          </div>
        </GlassCard>
      </div>
    </NavShell>
  );
}
