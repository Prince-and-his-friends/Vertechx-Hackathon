import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, RefreshCw, Trash2, Upload } from 'lucide-react';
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
import { usePageTitle } from '../lib/usePageTitle.js';

export default function TrusteePortal() {
  usePageTitle('Trustee approvals');
  const [status, setStatus] = useState(null);
  const [card, setCard] = useState(null);
  const [pubFpr, setPubFpr] = useState('');
  const [scanning, setScanning] = useState(false);
  const [manualJson, setManualJson] = useState('');
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [waitingQuorum, setWaitingQuorum] = useState(false);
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
        setError({ code: 'BAD_CARD', message: 'This QR code is not a trustee card.' });
        return false;
      }

      if (parsed?.t === 'center') {
        setError({
          code: 'BAD_CARD',
          message: 'This is an exam center card. Scan your trustee card instead.',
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
          message: 'This is not a valid trustee card.',
        });
        return false;
      }

      const currentStatus = status || (await loadStatus());
      if (currentStatus?.epoch && Number(parsed.e) !== Number(currentStatus.epoch)) {
        setError({
          code: 'OLD_CARD',
          message: `This card is for epoch ${parsed.e}, but epoch ${currentStatus.epoch} is active. Use your current card.`,
        });
        return false;
      }

      try {
        await saveTrusteeCard(parsed);
      } catch {
        // IndexedDB unavailable (e.g. private browsing): keep the card for this tab only.
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('ghost_fallback_trustee_card', JSON.stringify(parsed));
        }
      }
      setCard(parsed);
      setManualJson('');
      setNotice(`Card loaded: trustee ${parsed.i}, epoch ${parsed.e}.`);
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
            message: err?.message || 'Camera unavailable. Paste the card text below instead.',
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
      // IndexedDB unavailable: the session copy below is the only one.
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('ghost_fallback_trustee_card');
    }
    setCard(null);
    setPubFpr('');
    setNotice('Card removed from this device.');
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
      setWaitingQuorum(res.count < res.threshold);
      setNotice(
        res.result === 'released'
          ? 'Quorum reached. The release is open.'
          : res.result === 'armed'
            ? 'Quorum reached. Papers open automatically at the release time.'
            : `Approval recorded (${res.count} of ${res.threshold}).`,
      );
      await loadStatus();
    } catch (err) {
      setError(err);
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
      setWaitingQuorum(res.count < res.threshold);
      setNotice(
        res.result === 'archive_open'
          ? 'Quorum reached. The archive is open for leak tracing.'
          : `Approval recorded (${res.count} of ${res.threshold}).`,
      );
      await loadStatus();
    } catch (err) {
      setError(err);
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
      setNotice(
        res.switched
          ? 'Quorum reached. Version 2 is now active.'
          : `Approval recorded (${res.count} of ${res.threshold}).`,
      );
      await loadStatus();
    } catch (err) {
      setError(err);
    } finally {
      setBusyAction('');
    }
  };

  const epochMismatch = Boolean(card && status?.epoch && Number(card.e) !== Number(status.epoch));
  const releaseOpenish = ['RELEASE_OPEN', 'EXAM_CLOSED', 'AUDIT_DONE'].includes(status?.state);

  return (
    <NavShell rightMeta={status && <Countdown t0={status.t0} serverTime={status.server_time} />}>
      <div className="trustee-container stack-md">
        <header className="page-header">
          <div>
            <h1 className="page-title">Trustee approvals</h1>
            <p className="page-desc">
              Load your trustee card, then approve what HQ has asked for. Your private key stays on this device; only
              signed approvals are sent.
            </p>
          </div>
        </header>

        <ErrorBanner error={error} onDismiss={() => setError(null)} />
        {epochMismatch && (
          <ErrorBanner
            error={{
              code: 'OLD_CARD',
              message: `This card is for epoch ${card.e}, but epoch ${status.epoch} is active. Remove it and load your current card.`,
            }}
          />
        )}

        {notice && (
          <div className="banner banner-success row-wrap" role="status">
            <CheckCircle2 size={16} aria-hidden="true" /> {notice}
          </div>
        )}

        <GlassCard title="Your card" subtitle={card ? undefined : 'Scan the QR code on your printed trustee card.'}>
          {card ? (
            <div className="stack-md">
              <div className="row-between">
                <div>
                  <div style={{ fontSize: 17, fontWeight: 600 }}>
                    Trustee {card.i} · epoch {card.e}
                  </div>
                  <div className="row-wrap" style={{ marginTop: 6 }}>
                    <span className="muted" style={{ fontSize: 13 }}>
                      Key fingerprint
                    </span>
                    <HashText value={(card?.k && pubFpr) || 'Computing…'} allowExpand={false} />
                  </div>
                </div>
                {epochMismatch && <StatusBadge label="Old card" tone="red" />}
              </div>

              <div className="row-wrap">
                <button type="button" className="btn btn-sm" onClick={loadStatus}>
                  <RefreshCw size={14} aria-hidden="true" /> Refresh
                </button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={handleForgetCard}>
                  <Trash2 size={14} aria-hidden="true" /> Forget card
                </button>
              </div>
              {isMockMode() && (
                <div className="row-wrap">
                  <span className="muted" style={{ fontSize: 13 }}>
                    Demo: act as trustee
                  </span>
                  <div className="segmented" role="group" aria-label="Demo trustee">
                    {[1, 2, 3, 4, 5].map((idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={Number(card.i) === idx ? 'active' : ''}
                        aria-pressed={Number(card.i) === idx}
                        onClick={() => handleLoadMockCard(idx)}
                      >
                        {idx}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="stack-md">
              {!scanning ? (
                <button type="button" className="btn btn-primary btn-block" onClick={handleStartScan}>
                  <Camera size={16} aria-hidden="true" /> Scan card
                </button>
              ) : (
                <button type="button" className="btn btn-block" onClick={handleStopScan}>
                  Stop camera
                </button>
              )}

              {scanning && <div id="trustee-qr-reader" className="qr-scanner-box" />}

              <div>
                <label className="field-label" htmlFor="manual-card-json">
                  No camera? Paste the card text
                </label>
                <textarea
                  id="manual-card-json"
                  className="textarea font-mono"
                  style={{ minHeight: 88 }}
                  spellCheck={false}
                  autoComplete="off"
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
                    <Upload size={14} aria-hidden="true" /> Load pasted card
                  </button>
                  {isMockMode() && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => handleLoadMockCard()}>
                      Use a demo card
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </GlassCard>

        <GlassCard
          title="Approve release"
          subtitle="Papers open at the release time once 3 trustees approve."
        >
          <div className="stack-md">
            <QuorumMeter
              label="Release"
              count={status?.quorum?.release ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel={status?.tokens_ready ? 'Open' : 'Armed'}
            />
            <button
              type="button"
              className="btn btn-primary btn-lg btn-block"
              disabled={!card || epochMismatch || Boolean(busyAction) || Boolean(status?.tokens_ready)}
              onClick={handleApproveRelease}
            >
              {status?.tokens_ready
                ? 'Release is open'
                : busyAction === 'release'
                  ? 'Signing…'
                  : 'Approve release'}
            </button>
          </div>
        </GlassCard>

        <GlassCard
          title="Switch to version 2"
          subtitle="Only if version 1 may have leaked. Revokes version 1; not possible once the release is open."
        >
          <div className="stack-md">
            <QuorumMeter
              label="Switch"
              count={status?.quorum?.switch ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel="Version 2 active"
            />
            <button
              type="button"
              className="btn btn-amber btn-block"
              disabled={!card || epochMismatch || Boolean(busyAction) || status?.active_version === 2 || releaseOpenish}
              onClick={handleSwitchV2}
            >
              {status?.active_version === 2
                ? 'Version 2 is active'
                : releaseOpenish
                  ? 'Not possible after release'
                  : busyAction === 'switch'
                    ? 'Signing…'
                    : 'Approve switch to version 2'}
            </button>
          </div>
        </GlassCard>

        <GlassCard
          title="Open archive"
          subtitle="Lets analysts trace a leaked paper. Approve only when HQ asks."
        >
          <div className="stack-md">
            <QuorumMeter
              label="Archive"
              count={status?.quorum?.archive ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel="Open"
            />
            <button
              type="button"
              className="btn btn-block"
              disabled={!card || epochMismatch || Boolean(busyAction)}
              onClick={handleApproveArchive}
            >
              {busyAction === 'archive' ? 'Signing…' : 'Approve archive opening'}
            </button>
          </div>
        </GlassCard>
      </div>
    </NavShell>
  );
}
