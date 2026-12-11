import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  Camera,
  CheckCircle2,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  clearTrusteeCard,
  getTrusteeCard,
  saveTrusteeCard,
} from '../lib/offlineStore.js';
import { startScan } from '../lib/qrScan.js';
import { b64uDecode, fingerprint, pubFromSeed } from '../lib/webcrypto.js';
import {
  getStatus,
  isMockMode,
  submitCompromiseSwitch,
  submitQuorumShare,
} from '../services/api.js';
import { Countdown } from '../components/Countdown.jsx';
import { ErrorBanner } from '../components/ErrorBanner.jsx';
import { GlassCard } from '../components/GlassCard.jsx';
import { HashText } from '../components/HashText.jsx';
import { NavShell } from '../components/NavShell.jsx';
import { QuorumMeter } from '../components/QuorumMeter.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { useTrusteeApprovals } from '../lib/trusteeApprovals.js';

export default function TrusteePortal() {
  const [status, setStatus] = useState(null);
  const [card, setCard] = useState(null);
  const [pubFpr, setPubFpr] = useState('');
  const [scanning, setScanning] = useState(false);
  const [manualJson, setManualJson] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [waitingQuorum, setWaitingQuorum] = useState(false);
  const { approved, markApproved } = useTrusteeApprovals(status);
  const stopScanRef = useRef(null);

  const loadStatus = useCallback(async () => {
    try {
      const next = await getStatus();
      setStatus(next);
      return next;
    } catch (err) {
      setError(err);
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (!cancelled) {
        await loadStatus();
        try {
          const saved = await getTrusteeCard();
          if (!cancelled && saved) setCard(saved);
        } catch {
          if (typeof sessionStorage !== 'undefined') {
            const raw = sessionStorage.getItem('ghost_fallback_trustee_card');
            if (!cancelled && raw) setCard(JSON.parse(raw));
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadStatus]);

  useEffect(() => {
    if (!card?.k) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const seedBytes = b64uDecode(card.k);
        const pub = pubFromSeed(seedBytes);
        const fpr = await fingerprint(pub);
        if (!cancelled) setPubFpr(fpr);
      } catch {
        if (!cancelled) setPubFpr('LOCAL-CARD');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [card]);

  // Poll only while waiting for quorum, and refresh on tab return
  useEffect(() => {
    if (!waitingQuorum) return undefined;
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      const next = await loadStatus();
      if (next && next.quorum?.release >= 3 && next.quorum?.archive >= 3) {
        setWaitingQuorum(false);
      }
    };
    document.addEventListener('visibilitychange', check);
    const id = setInterval(check, 2000);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', check);
    };
  }, [waitingQuorum, loadStatus]);

  useEffect(() => {
    return () => {
      if (stopScanRef.current) {
        stopScanRef.current().catch?.(() => {});
      }
    };
  }, []);

  const handleParsedCardText = useCallback(
    async (rawText) => {
      setError(null);
      setNotice('');
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        setError({ code: 'BAD_CARD', message: 'QR payload is not valid JSON.' });
        return false;
      }

      if (parsed?.t === 'center') {
        setError({
          code: 'BAD_CARD',
          message: 'That looks like a Center card QR. Scan a Trustee card (1–5) on this page instead.',
        });
        return false;
      }

      const trusteeNum = Number(parsed?.i);
      if (
        parsed?.t !== 'trustee' ||
        !Number.isInteger(trusteeNum) ||
        trusteeNum < 1 ||
        trusteeNum > 5 ||
        !parsed?.k ||
        !parsed?.rs ||
        !parsed?.as
      ) {
        setError({
          code: 'BAD_CARD',
          message: 'Not a valid trustee card payload (expected trustee 1–5 with keys and shares).',
        });
        return false;
      }

      const currentStatus = status || (await loadStatus());
      if (currentStatus?.epoch && Number(parsed.e) !== Number(currentStatus.epoch)) {
        setError({
          code: 'OLD_CARD',
          message: `Old card: card epoch ${parsed.e} does not match active epoch ${currentStatus.epoch}.`,
        });
        return false;
      }

      try {
        await saveTrusteeCard(parsed);
      } catch {
        // Fallback while C0 offlineStore stub is still unimplemented
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('ghost_fallback_trustee_card', JSON.stringify(parsed));
        }
      }
      setCard(parsed);
      setManualJson('');
      setNotice(`Trustee ${parsed.i} card saved for epoch ${parsed.e}.`);
      return true;
    },
    [status, loadStatus],
  );

  const handleStartScan = () => {
    setError(null);
    setScanning(true);
  };

  const handleStopScan = async () => {
    setScanning(false);
    try {
      await stopScanRef.current?.();
    } finally {
      stopScanRef.current = null;
    }
  };

  // Start html5-qrcode only AFTER #trustee-qr-reader is mounted in the DOM
  useEffect(() => {
    if (!scanning) return undefined;
    let cancelled = false;

    (async () => {
      try {
        const stop = await startScan('trustee-qr-reader', async (text) => {
          const ok = await handleParsedCardText(text);
          if (ok && !cancelled) {
            await stop?.();
            stopScanRef.current = null;
            setScanning(false);
          }
        });
        if (cancelled) {
          await stop?.();
        } else {
          stopScanRef.current = stop;
        }
      } catch (err) {
        if (!cancelled) {
          setScanning(false);
          setError({
            code: 'SCAN_ERROR',
            message: err?.message || 'Camera unavailable. Paste card JSON below instead.',
          });
        }
      }
    })();

    return () => {
      cancelled = true;
      const stop = stopScanRef.current;
      stopScanRef.current = null;
      stop?.().catch?.(() => {});
    };
  }, [scanning, handleParsedCardText]);

  const handleForgetCard = async () => {
    try {
      await clearTrusteeCard();
    } catch {
      // Ignore while C0 offlineStore stub is unimplemented
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('ghost_fallback_trustee_card');
    }
    setCard(null);
    setPubFpr('');
    setNotice('Trustee card cleared from this device.');
  };

  const handleLoadMockCard = async (forcedIndex) => {
    const epoch = status?.epoch || 7;
    const sampleIndex = forcedIndex || ((status?.quorum?.release || 0) % 5) + 1;
    const sample = {
      t: 'trustee',
      e: epoch,
      i: sampleIndex,
      k: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      rs: 'AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      as: 'AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    };
    await handleParsedCardText(JSON.stringify(sample));
  };

  const handleApproveRelease = async () => {
    if (!card) return;
    setBusyAction('release');
    setError(null);
    setNotice('');
    try {
      const res = await submitQuorumShare(
        card.e,
        'release',
        card.rs,
        { id: `trustee:${card.i}`, seed: card.k },
      );
      markApproved(card.e, card.i, 'release');
      setWaitingQuorum(res.count < res.threshold);
      setNotice(
        res.result === 'released'
          ? 'Quorum reached and T0 passed — release is OPEN!'
          : res.result === 'armed'
            ? '3/3 quorum armed! Tokens release automatically at T0.'
            : `Release share accepted (${res.count}/${res.threshold}).`,
      );
      await loadStatus();
    } catch (err) {
      if (err?.code === 'DUPLICATE') {
        markApproved(card.e, card.i, 'release');
        setNotice('You have already approved the release.');
      } else {
        setError(err);
      }
      await loadStatus();
    } finally {
      setBusyAction('');
    }
  };

  const handleApproveArchive = async () => {
    if (!card) return;
    setBusyAction('archive');
    setError(null);
    setNotice('');
    try {
      const res = await submitQuorumShare(
        card.e,
        'archive',
        card.as,
        { id: `trustee:${card.i}`, seed: card.k },
      );
      markApproved(card.e, card.i, 'archive');
      setWaitingQuorum(res.count < res.threshold);
      setNotice(
        res.result === 'archive_open'
          ? '3/3 archive quorum reached — Forensics Lab is now unlocked!'
          : `Archive share accepted (${res.count}/${res.threshold}).`,
      );
      await loadStatus();
    } catch (err) {
      if (err?.code === 'DUPLICATE') {
        markApproved(card.e, card.i, 'archive');
        setNotice('You have already approved opening the archive.');
        await loadStatus();
      } else {
        setError(err);
      }
    } finally {
      setBusyAction('');
    }
  };

  const handleSwitchV2 = async () => {
    if (!card) return;
    setBusyAction('switch');
    setError(null);
    setNotice('');
    try {
      const res = await submitCompromiseSwitch(
        card.e,
        { id: `trustee:${card.i}`, seed: card.k },
        1,
        2,
      );
      markApproved(card.e, card.i, 'switch');
      setNotice(
        res.switched
          ? 'v2 switch approved! Active version is now v2.'
          : `v2 switch vote recorded (${res.count}/${res.threshold}).`,
      );
      await loadStatus();
    } catch (err) {
      if (err?.code === 'DUPLICATE') {
        markApproved(card.e, card.i, 'switch');
        setNotice('You have already approved the v2 switch.');
        await loadStatus();
      } else {
        setError(err);
      }
    } finally {
      setBusyAction('');
    }
  };

  const epochMismatch = Boolean(card && status?.epoch && Number(card.e) !== Number(status.epoch));
  // One-time actions: once this trustee has approved (or the quorum is already complete),
  // the button locks and fades so it cannot be pressed again.
  const threshold = status?.threshold ?? 3;
  const releaseStates = ['QUORUM_ARMED', 'RELEASE_OPEN', 'EXAM_CLOSED', 'AUDIT_DONE'];
  const releaseOpenStates = ['RELEASE_OPEN', 'EXAM_CLOSED', 'AUDIT_DONE'];
  const releaseMine = Boolean(card && approved(card.e, card.i, 'release'));
  const releaseMet = (status?.quorum?.release ?? 0) >= threshold || releaseStates.includes(status?.state);
  const switchMine = Boolean(card && approved(card.e, card.i, 'switch'));
  const switchClosed = status?.active_version === 2 || releaseOpenStates.includes(status?.state);
  const archiveMine = Boolean(card && approved(card.e, card.i, 'archive'));
  const archiveMet = Boolean(status?.archive_open) || (status?.quorum?.archive ?? 0) >= threshold;

  return (
    <NavShell
      rightMeta={
        status && (
          <div className="row-wrap">
            <StatusBadge label={`Epoch ${status.epoch}`} tone="cyan" />
            <StatusBadge label={status.state} pulse />
            <Countdown t0={status.t0} serverTime={status.server_time} />
          </div>
        )
      }
    >
      <div className="trustee-container stack-md">
        <ErrorBanner error={error} onDismiss={() => setError(null)} />
        {epochMismatch && (
          <ErrorBanner
            error={{
              code: 'OLD_CARD',
              message: `Old card: stored card is for epoch ${card.e}, but active epoch is ${status.epoch}. Forget this card and scan a new one.`,
            }}
          />
        )}

        {notice && (
          <div className="banner banner-success">
            <div className="row-wrap">
              <CheckCircle2 size={17} />
              <span>{notice}</span>
            </div>
          </div>
        )}

        {/* 1. Card Scan / Device Key */}
        <GlassCard
          title="1. Trustee Card"
          subtitle="Scan your printed QR card (Ed25519 key stays on this phone)"
          icon={KeyRound}
        >
          {card ? (
            <div className="stack-md">
              <div className="row-between">
                <div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>
                    Trustee {card.i}, epoch {card.e}
                  </div>
                  <div className="row-wrap" style={{ marginTop: 6 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>TrusteePub:</span>
                    <HashText value={(card?.k && pubFpr) || 'Computing…'} allowExpand={false} />
                  </div>
                </div>
                {epochMismatch && <StatusBadge label="Old card" tone="red" />}
              </div>

              <div className="row-wrap">
                <button type="button" className="btn btn-sm btn-danger" onClick={handleForgetCard}>
                  <Trash2 size={14} /> Forget card
                </button>
                <button type="button" className="btn btn-sm" onClick={loadStatus}>
                  <RefreshCw size={14} /> Refresh status
                </button>
              </div>
              {isMockMode() && (
                <div className="stack-sm">
                  <span style={{ fontSize: 11, color: 'var(--amber-bright)' }}>
                    Switch trustee identity (Demo Mode):
                  </span>
                  <div className="row-wrap">
                    {[1, 2, 3, 4, 5].map((idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={`btn btn-sm ${Number(card.i) === idx ? 'btn-primary' : 'btn-amber'}`}
                        onClick={() => handleLoadMockCard(idx)}
                      >
                        T{idx}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="stack-md">
              <div className="row-wrap">
                {!scanning ? (
                  <button type="button" className="btn btn-primary btn-block" onClick={handleStartScan}>
                    <Camera size={16} /> Scan Trustee QR Card
                  </button>
                ) : (
                  <button type="button" className="btn btn-danger btn-block" onClick={handleStopScan}>
                    Stop Camera Scanner
                  </button>
                )}
              </div>

              {scanning && <div id="trustee-qr-reader" className="qr-scanner-box" />}

              <div>
                <label className="field-label" htmlFor="manual-card-json">
                  Or paste card JSON manually
                </label>
                <textarea
                  id="manual-card-json"
                  className="textarea"
                  style={{ minHeight: 88 }}
                  placeholder='{"t":"trustee","e":7,"i":1,"k":"...","rs":"...","as":"..."}'
                  value={manualJson}
                  onChange={(e) => setManualJson(e.target.value)}
                />
                <div className="row-wrap" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!manualJson.trim()}
                    onClick={() => handleParsedCardText(manualJson)}
                  >
                    <Upload size={14} /> Load pasted card
                  </button>
                  {isMockMode() && (
                    <button
                      type="button"
                      className="btn btn-sm btn-amber"
                      onClick={() => handleLoadMockCard()}
                    >
                      Load Demo Trustee Card
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </GlassCard>

        {/* 2. Approve Release */}
        <GlassCard
          title="2. Approve Release"
          subtitle="Submits your signed release share (rs) to arm T0 paper release"
          icon={CheckCircle2}
        >
          <div className="stack-md">
            <QuorumMeter
              label="Release Quorum"
              count={status?.quorum?.release ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel={status?.tokens_ready ? 'RELEASE OPEN' : 'ARMED'}
            />
            <button
              type="button"
              className={`btn btn-primary btn-lg btn-block ${releaseMine ? 'btn-done' : ''}`.trim()}
              disabled={
                !card || epochMismatch || Boolean(busyAction) || Boolean(status?.tokens_ready) || releaseMine || releaseMet
              }
              onClick={handleApproveRelease}
            >
              {busyAction === 'release' ? (
                'Signing & Sending…'
              ) : releaseMine ? (
                <>
                  <CheckCircle2 size={17} /> You approved the release
                </>
              ) : status?.tokens_ready ? (
                'Release Already Open'
              ) : releaseMet ? (
                'Release quorum reached'
              ) : (
                'Approve Release (Sign Share)'
              )}
            </button>
          </div>
        </GlassCard>

        {/* 3. Approve v2 Switch */}
        <GlassCard
          title="3. Emergency v2 Switch"
          subtitle="Revokes v1 and switches to Group B (v2). Refused once release opens."
          icon={ShieldAlert}
        >
          <div className="stack-md">
            <QuorumMeter
              label="v2 Compromise Switch"
              count={status?.quorum?.switch ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel="v2 ACTIVE"
            />
            <button
              type="button"
              className={`btn btn-amber btn-block ${switchMine ? 'btn-done' : ''}`.trim()}
              disabled={!card || epochMismatch || Boolean(busyAction) || switchClosed || switchMine}
              onClick={handleSwitchV2}
            >
              {busyAction === 'switch' ? (
                'Signing Vote…'
              ) : switchMine ? (
                <>
                  <CheckCircle2 size={16} /> You approved the v2 switch
                </>
              ) : status?.active_version === 2 ? (
                'v2 Already Active'
              ) : releaseOpenStates.includes(status?.state) ? (
                'Switch Locked (Release Already Open)'
              ) : (
                'Approve v2 Switch (Revoke v1)'
              )}
            </button>
          </div>
        </GlassCard>

        {/* 4. Open Archive for Forensics */}
        <GlassCard
          title="4. Open Archive for Forensics"
          subtitle="One-tap leak drill approval: submits your archive share (as)"
          icon={Archive}
        >
          <div className="stack-md">
            <QuorumMeter
              label="Archive Quorum"
              count={status?.quorum?.archive ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel="ARCHIVE OPEN"
            />
            <button
              type="button"
              className={`btn btn-violet btn-lg btn-block ${archiveMine ? 'btn-done' : ''}`.trim()}
              disabled={!card || epochMismatch || Boolean(busyAction) || archiveMine || archiveMet}
              onClick={handleApproveArchive}
            >
              {busyAction === 'archive' ? (
                'Signing & Sending…'
              ) : archiveMine ? (
                <>
                  <CheckCircle2 size={17} /> You approved opening the archive
                </>
              ) : archiveMet ? (
                'Archive Already Open'
              ) : (
                'Approve Archive Open (1-Tap)'
              )}
            </button>
          </div>
        </GlassCard>

        <div className="banner banner-info">
          <span>
            <strong>Signing guarantee:</strong> Your <code>TrusteeKey</code> seed never leaves this
            device. Only Ed25519 request signatures and the selected share are transmitted.
          </span>
        </div>
      </div>
    </NavShell>
  );
}
