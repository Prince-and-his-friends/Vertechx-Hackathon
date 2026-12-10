import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ExternalLink, ShieldCheck, XCircle } from 'lucide-react';
import {
  getAnchor,
  getAuditLog,
  getAuthSession,
  getMerkleProof,
  isMockMode,
  verifyAuditChain,
} from '../services/api.js';
import { verifyRootSig } from '../lib/webcrypto.js';
import { ErrorBanner } from '../components/ErrorBanner.jsx';
import { GlassCard } from '../components/GlassCard.jsx';
import { HashText } from '../components/HashText.jsx';
import { NavShell } from '../components/NavShell.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { humanize } from '../lib/labels.js';
import { usePageTitle } from '../lib/usePageTitle.js';

export default function AuditMerkleView() {
  usePageTitle('Audit');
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

  const session = getAuthSession();
  const hasAnalyst = Boolean(session.token) && (session.role === 'analyst' || session.role === 'admin');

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
        // The table shows a sign-in hint until the log loads.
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
      if (!res.ok) throw new Error('No saved snapshot is available.');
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

  const exitSnapshot = async () => {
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
  };

  return (
    <NavShell rightMeta={snapshotMode ? <StatusBadge label="SNAPSHOT (not live)" tone="amber" /> : null}>
      <header className="page-header">
        <div>
          <h1 className="page-title">Audit</h1>
          <p className="page-desc">
            Check the published root, any paper&apos;s inclusion proof and the tamper-evident event log.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm btn-ghost" onClick={handleLoadSnapshot}>
            Load snapshot
          </button>
          {anchor?.external_ref && (
            <a href={anchor.external_ref} target="_blank" rel="noreferrer" className="btn btn-sm">
              Open public anchor <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
        </div>
      </header>

      {snapshotMode && (
        <div className="banner banner-warn row-between">
          <span>
            <strong>SNAPSHOT (not live).</strong> These values are saved data, not the running system.
          </span>
          <button type="button" className="btn btn-sm" onClick={exitSnapshot}>
            Exit snapshot
          </button>
        </div>
      )}

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      <GlassCard
        title="Published anchor"
        subtitle={`Compare these values with the public anchor${anchor?.epoch ? ` for epoch ${anchor.epoch}` : ''}.`}
        actions={
          rootSigValid !== null && (
            <StatusBadge
              label={rootSigValid ? 'Root signature valid' : 'Root signature invalid'}
              tone={rootSigValid ? 'green' : 'red'}
            />
          )
        }
      >
        {anchor ? (
          <dl className="fact-list">
            <div>
              <dt>Merkle root</dt>
              <dd>
                <HashText value={anchor.root} />
              </dd>
            </div>
            <div>
              <dt>Signing key</dt>
              <dd className="font-mono">{anchor.sign_fpr || '–'}</dd>
            </div>
            <div>
              <dt>Audit key</dt>
              <dd className="font-mono">{anchor.audit_fpr || '–'}</dd>
            </div>
            <div>
              <dt>Chain head</dt>
              <dd>
                <HashText value={anchor.chain_head} />
              </dd>
            </div>
            <div>
              <dt>Root signature</dt>
              <dd>
                <HashText value={anchor.root_sig} />
              </dd>
            </div>
          </dl>
        ) : (
          <Skeleton lines={2} height={24} />
        )}
      </GlassCard>

      <GlassCard
        title="Inclusion proof"
        subtitle="The hash path from one paper to the published root."
        actions={
          <form
            className="row-wrap"
            onSubmit={(e) => {
              e.preventDefault();
              fetchProof(center, version);
            }}
          >
            <label className="muted" htmlFor="proof-center" style={{ fontSize: 13 }}>
              Center
            </label>
            <input
              id="proof-center"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              className="input tabular"
              style={{ width: 84 }}
              value={center}
              onChange={(e) => setCenter(Number(e.target.value) || 1)}
            />
            <select
              className="select"
              style={{ width: 'auto' }}
              value={version}
              onChange={(e) => setVersion(Number(e.target.value))}
              aria-label="Paper version"
            >
              <option value={1}>Version 1</option>
              <option value={2}>Version 2</option>
            </select>
            <button type="submit" className="btn btn-sm" disabled={busyProof}>
              {busyProof ? 'Checking…' : 'Check'}
            </button>
          </form>
        }
      >
        {proof ? (
          <div className="stack-md">
            <div className="row-between">
              <div className="row-wrap">
                <StatusBadge label={proof.ok ? 'Verified' : 'Mismatch'} tone={proof.ok ? 'green' : 'red'} />
                <span className="muted" style={{ fontSize: 13 }}>
                  Center {proof.center} · version {proof.version} · leaf {proof.index}
                </span>
              </div>
              <HashText value={proof.leaf} label="Leaf" />
            </div>

            <ol className="merkle-path">
              {(proof.proof || []).map((sib, level) => {
                const side = ((proof.index >> level) & 1) === 0 ? 'right' : 'left';
                return (
                  <li key={level} className={`merkle-step ${proof.ok ? 'ok' : 'bad'}`}>
                    <span className="row-wrap">
                      {proof.ok ? (
                        <CheckCircle2 size={15} style={{ color: 'var(--green)' }} aria-hidden="true" />
                      ) : (
                        <XCircle size={15} style={{ color: 'var(--red)' }} aria-hidden="true" />
                      )}
                      <span style={{ fontSize: 13, fontWeight: 600 }}>Level {level}</span>
                      <span className="muted" style={{ fontSize: 12.5 }}>
                        {side} sibling
                      </span>
                    </span>
                    <HashText value={sib} />
                  </li>
                );
              })}
              <li className={`merkle-step ${proof.ok ? 'ok' : 'bad'}`}>
                <span className="row-wrap">
                  {proof.ok ? (
                    <CheckCircle2 size={15} style={{ color: 'var(--green)' }} aria-hidden="true" />
                  ) : (
                    <XCircle size={15} style={{ color: 'var(--red)' }} aria-hidden="true" />
                  )}
                  <span style={{ fontSize: 13, fontWeight: 600 }}>Published root</span>
                </span>
                <HashText value={proof.root} />
              </li>
            </ol>
          </div>
        ) : (
          <Skeleton lines={5} height={22} />
        )}
      </GlassCard>

      <GlassCard
        title="Event log"
        subtitle="Each entry is hash-linked to the one before it, with signed checkpoints."
        actions={
          <div className="row-wrap">
            <button type="button" className="btn btn-sm btn-ghost" disabled={!hasAnalyst} onClick={refreshAudit}>
              Refresh log
            </button>
            <button
              type="button"
              className="btn btn-success btn-sm"
              disabled={!hasAnalyst || busyVerify}
              onClick={handleVerifyChain}
            >
              <ShieldCheck size={14} aria-hidden="true" /> {busyVerify ? 'Verifying…' : 'Verify chain'}
            </button>
          </div>
        }
      >
        <div className="stack-md">
          {verifyResult && (
            <div className={`banner ${verifyResult.ok ? 'banner-success' : 'banner-error'}`} role="status">
              {verifyResult.ok ? (
                <span>
                  <strong>Chain verified:</strong> {verifyResult.length} entries checked; {verifyResult.checkpoints}{' '}
                  checkpoints {verifyResult.checkpoints_ok ? 'valid' : 'INVALID'}.
                </span>
              ) : (
                <span>
                  <strong>Chain broken at entry {verifyResult.first_bad_id}:</strong> {verifyResult.reason}
                </span>
              )}
            </div>
          )}

          {auditLog ? (
            <div className="table-wrap">
              <table className="hud-table">
                <thead>
                  <tr>
                    <th scope="col">ID</th>
                    <th scope="col">Time</th>
                    <th scope="col">Event</th>
                    <th scope="col">Checkpoint</th>
                    <th scope="col">Hash</th>
                  </tr>
                </thead>
                <tbody>
                  {(auditLog.entries || [])
                    .slice()
                    .reverse()
                    .map((entry) => (
                      <tr key={entry.id}>
                        <td className="tabular">{entry.id}</td>
                        <td className="tabular">
                          {new Date(entry.ts * 1000).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </td>
                        <td>
                          <strong title={entry.type}>{humanize(entry.type)}</strong>
                          {entry.data && Object.keys(entry.data).length > 0 && (
                            <div className="font-mono muted log-data">{JSON.stringify(entry.data)}</div>
                          )}
                        </td>
                        <td>{entry.checkpoint ? <StatusBadge label="Signed" tone="violet" /> : <span className="muted">–</span>}</td>
                        <td>
                          <HashText value={entry.hash} />
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted" style={{ margin: 0 }}>
              Sign in as an analyst or administrator to see the event log.
            </p>
          )}
        </div>
      </GlassCard>
    </NavShell>
  );
}
