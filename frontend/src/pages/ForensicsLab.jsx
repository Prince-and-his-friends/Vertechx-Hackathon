import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertOctagon,
  Camera,
  CheckCircle2,
  FileSearch,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  analyzeLeak,
  closeArchive,
  getAuthSession,
  getForensicsPresets,
  getStatus,
  setTamperMode,
} from '../services/api.js';
import { AuthGate } from '../components/AuthGate.jsx';
import { ErrorBanner } from '../components/ErrorBanner.jsx';
import { GlassCard } from '../components/GlassCard.jsx';
import { HashText } from '../components/HashText.jsx';
import { NavShell } from '../components/NavShell.jsx';
import { QuorumMeter } from '../components/QuorumMeter.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

const PRIMARY_PRESET_IDS = ['clean', 'altered', 'collusion_2', 'fabricated'];

export default function ForensicsLab() {
  const [status, setStatus] = useState(null);
  const [presets, setPresets] = useState([]);
  const [leakText, setLeakText] = useState('');
  const [selectedExtraPreset, setSelectedExtraPreset] = useState('');
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [snapshotMode, setSnapshotMode] = useState(false);
  const [authSession, setAuthSession] = useState(() => getAuthSession());

  const hasAnalyst =
    Boolean(authSession.token) &&
    (authSession.role === 'analyst' || authSession.role === 'admin');
  const isAdmin = Boolean(authSession.token) && authSession.role === 'admin';

  const loadData = useCallback(async () => {
    try {
      const s = await getStatus();
      setStatus(s);
    } catch (err) {
      setError(err);
    }
    if (hasAnalyst) {
      try {
        const list = await getForensicsPresets();
        setPresets(list);
      } catch {
        // Ignore until signed in
      }
    }
  }, [hasAnalyst]);

  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      if (!cancelled) await loadData();
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') sync();
    };
    Promise.resolve().then(sync);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [loadData]);

  const runAnalysis = async (payload) => {
    setBusy(true);
    setError(null);
    try {
      const res = await analyzeLeak(payload);
      setReport(res);
    } catch (err) {
      if (err?.code === 'TAMPER_DETECTED') {
        setReport(null);
      }
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleTamper = async (mode) => {
    setError(null);
    try {
      await setTamperMode(mode);
      await loadData();
    } catch (err) {
      setError(err);
    }
  };

  const handleCloseArchive = async () => {
    setError(null);
    try {
      await closeArchive();
      setReport(null);
      await loadData();
    } catch (err) {
      setError(err);
    }
  };

  const handleLoadSnapshot = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/snapshot/forensics.json');
      if (!res.ok) throw new Error('Snapshot JSON not found at /snapshot/forensics.json');
      const snap = await res.json();
      setStatus(snap.status);
      setReport(snap.report);
      setSnapshotMode(true);
    } catch (err) {
      setError({ code: 'SNAPSHOT_ERROR', message: err.message });
    } finally {
      setBusy(false);
    }
  };

  const primaryPresets = presets.filter((p) => PRIMARY_PRESET_IDS.includes(p.id));
  const extraPresets = presets.filter((p) => !PRIMARY_PRESET_IDS.includes(p.id));

  return (
    <NavShell
      rightMeta={
        <div className="row-wrap">
          {snapshotMode && <StatusBadge label="SNAPSHOT (not live)" tone="amber" />}
          {status && (
            <>
              <StatusBadge label={`Epoch ${status.epoch}`} tone="cyan" />
              <StatusBadge
                label={status.archive_open ? 'Archive Open' : 'Archive Sealed'}
                tone={status.archive_open ? 'green' : 'amber'}
              />
              {status.tamper && status.tamper !== 'off' && (
                <StatusBadge label={`Tamper: ${status.tamper}`} tone="red" pulse />
              )}
            </>
          )}
        </div>
      }
    >
      <div className="stack-lg">
        {snapshotMode && (
          <div className="banner banner-warn">
            <div>
              <strong>SNAPSHOT (not live):</strong> Displaying static pre-computed forensic data from{' '}
              <code>/snapshot/forensics.json</code>.
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setSnapshotMode(false);
                setReport(null);
                loadData();
              }}
            >
              Exit snapshot
            </button>
          </div>
        )}

        {/* Mandatory visible disclaimer */}
        <div className="disclaimer-strip" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="row-wrap">
            <ShieldAlert size={18} style={{ flexShrink: 0 }} />
            <span>
              <strong>Attribution Principle:</strong> A result names a paper copy, never a guilty
              person.
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={busy}
            onClick={handleLoadSnapshot}
          >
            <Camera size={14} /> Load Snapshot
          </button>
        </div>

        <ErrorBanner error={error} onDismiss={() => setError(null)} />
        {error?.code === 'ARCHIVE_CLOSED' && (
          <div className="row-wrap">
            <Link to="/trustee" className="btn btn-sm btn-violet">
              Open Trustee Portal to collect 3/5 archive shares →
            </Link>
          </div>
        )}

        {!hasAnalyst && (
          <AuthGate
            requiredRole="analyst"
            onAuthChange={(next) => setAuthSession(next)}
          />
        )}

        {/* Archive Gate & Tamper Integrity Simulation */}
        <div className="grid-hud grid-hud-2">
          <GlassCard
            title="Sealed Archive Status"
            subtitle={
              status?.archive_open
                ? 'Archive unsealed in RAM — forensic matching is enabled.'
                : 'Archive is sealed under ArchiveKey. Collect 3 of 5 trustee archive shares to unlock.'
            }
            icon={Lock}
            actions={
              <div className="row-wrap">
                <button type="button" className="btn btn-sm" onClick={loadData}>
                  Refresh status
                </button>
                {status?.archive_open && isAdmin && (
                  <button type="button" className="btn btn-sm btn-danger" onClick={handleCloseArchive}>
                    Close archive
                  </button>
                )}
              </div>
            }
          >
            <QuorumMeter
              label="Archive Quorum"
              count={status?.quorum?.archive ?? 0}
              threshold={status?.threshold ?? 3}
              armedLabel="ARCHIVE OPEN"
            />
          </GlassCard>

          <GlassCard
            title="Tamper Integrity Simulation (Admin)"
            subtitle="Toggle while the archive is open, then run analysis to trigger the Merkle gate alert."
            icon={AlertOctagon}
          >
            <div className="stack-sm">
              <div className="row-wrap">
                {['off', 'paper_questions', 'ciphertext'].map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className={`btn btn-sm ${
                      status?.tamper === mode
                        ? mode === 'off'
                          ? 'btn-success'
                          : 'btn-danger'
                        : ''
                    }`}
                    disabled={!isAdmin}
                    onClick={() => handleTamper(mode)}
                  >
                    {mode === 'off' ? 'Tamper: OFF' : `Tamper: ${mode}`}
                  </button>
                ))}
              </div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Simulates an attacker altering Center 7 v1 after anchor sealing. Merkle verification
                runs before any attribution.
              </p>
              {status?.tamper && status.tamper !== 'off' && (
                <div className="banner banner-error">
                  <span>
                    <strong>Tamper active ({status.tamper}):</strong> Run any preset below to trigger
                    the Merkle integrity gate alert.
                  </span>
                </div>
              )}
            </div>
          </GlassCard>
        </div>

        {/* Leak Input & Presets */}
        <GlassCard
          title="Leak Payload & Presets"
          subtitle="Paste leaked text or launch a forensic preset to verify Merkle integrity and compute attribution"
          icon={FileSearch}
        >
          <div className="stack-md">
            <div>
              <span className="field-label">Quick Presets (4 Primary Drills)</span>
              <div className="row-wrap">
                {(primaryPresets.length
                  ? primaryPresets
                  : [
                      { id: 'clean', name: 'Clean' },
                      { id: 'altered', name: 'Altered' },
                      { id: 'collusion_2', name: '2-Center Collusion' },
                      { id: 'fabricated', name: 'Fabricated' },
                    ]
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="btn btn-violet btn-sm"
                    disabled={!hasAnalyst || busy}
                    onClick={() => runAnalysis({ preset: preset.id })}
                    title={preset.description}
                  >
                    <Sparkles size={13} /> {preset.name}
                  </button>
                ))}
              </div>
            </div>

            {extraPresets.length > 0 && (
              <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
                <div style={{ flex: '1 1 260px', maxWidth: 400 }}>
                  <label className="field-label" htmlFor="more-presets">
                    More presets
                  </label>
                  <select
                    id="more-presets"
                    className="select"
                    value={selectedExtraPreset}
                    onChange={(e) => setSelectedExtraPreset(e.target.value)}
                  >
                    <option value="">Choose a preset…</option>
                    {extraPresets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.expected_verdict})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!hasAnalyst || !selectedExtraPreset || busy}
                  onClick={() => runAnalysis({ preset: selectedExtraPreset })}
                >
                  Run selected preset
                </button>
              </div>
            )}

            <div>
              <label className="field-label" htmlFor="leak-textarea">
                Pasted Leak Text
              </label>
              <textarea
                id="leak-textarea"
                className="textarea"
                placeholder="Paste leaked question stems and options here…"
                value={leakText}
                onChange={(e) => setLeakText(e.target.value)}
              />
            </div>

            <div className="row-wrap">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!hasAnalyst || !leakText.trim() || busy}
                onClick={() => runAnalysis({ text: leakText })}
              >
                {busy ? 'Analyzing…' : 'Analyze Pasted Text'}
              </button>
            </div>
          </div>
        </GlassCard>

        {/* Forensic Report */}
        {report && (
          <div className="stack-lg hud-enter">
            {/* Merkle Pre-Check Badge */}
            <div className="banner banner-success">
              <div className="row-wrap">
                <ShieldCheck size={18} />
                <span>
                  <strong>Integrity verified against external root</strong>
                </span>
                <HashText value={report.merkle?.root} label="root" />
              </div>
            </div>

            <GlassCard
              title="Forensic Attribution Verdict"
              icon={CheckCircle2}
              actions={
                <div className="row-wrap">
                  <StatusBadge label={report.verdict} />
                  {report.tier && <StatusBadge label={`Tier: ${report.tier}`} tone={report.tier === 'HIGH' ? 'green' : report.tier === 'MEDIUM' ? 'amber' : 'red'} />}
                </div>
              }
            >
              <div className="stack-md">
                <div className="grid-kpis">
                  <div className="kpi-box">
                    <div className="kpi-label">Evidence gap to runner-up</div>
                    <div className="kpi-value font-mono">{Number(report.gap ?? 0).toFixed(2)}</div>
                    <div className="kpi-sub">Separation score (not probability of guilt)</div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">Leaked Items</div>
                    <div className="kpi-value font-mono">{report.summary?.leaked ?? 0}</div>
                    <div className="kpi-sub">Total analyzed fragments</div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">Exact / Altered</div>
                    <div className="kpi-value font-mono">
                      {report.summary?.exact ?? 0} / {report.summary?.altered ?? 0}
                    </div>
                    <div className="kpi-sub">Matched against sealed bank</div>
                  </div>
                  <div className="kpi-box">
                    <div className="kpi-label">Unmatched</div>
                    <div className="kpi-value font-mono">{report.summary?.unmatched ?? 0}</div>
                    <div className="kpi-sub">Out-of-bank or forged</div>
                  </div>
                </div>

                {report.setter_flag?.raised && (
                  <div className="banner banner-warn">
                    <span>
                      <strong>Setter-side flag raised:</strong> Concentrated items traced to Setter{' '}
                      <strong className="font-mono">{report.setter_flag.setter}</strong> across
                      multiple paper copies.
                    </span>
                  </div>
                )}

                {Array.isArray(report.notes) && report.notes.length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-secondary)', fontSize: 13 }}>
                    {report.notes.map((n, idx) => (
                      <li key={idx}>{n}</li>
                    ))}
                  </ul>
                )}
              </div>
            </GlassCard>

            <div className="grid-hud grid-hud-2">
              <GlassCard title="Ranked Paper Candidates" subtitle="Scored by stem similarity (S_q) + watermark order (O)">
                <div className="stack-sm">
                  {(report.candidates || []).map((cand, idx) => (
                    <div key={`${cand.center}-${cand.version}-${idx}`} className="merkle-step">
                      <div>
                        <strong className="font-mono">
                          #{idx + 1} · Center {cand.center} (v{cand.version})
                        </strong>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          Matched: {cand.matched} · S_q: {cand.s_q} · O: {cand.o}
                        </div>
                      </div>
                      <span className="badge badge-cyan font-mono">Score {cand.score}</span>
                    </div>
                  ))}
                  {(!report.candidates || report.candidates.length === 0) && (
                    <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>No matching paper candidates.</p>
                  )}
                </div>
              </GlassCard>

              <GlassCard title="Minimum Paper Cover" subtitle="Assigned questions per cover paper">
                <div className="stack-sm">
                  {(report.cover || []).map((item, idx) => (
                    <div key={`${item.center}-${item.version}-${idx}`} className="kpi-box">
                      <div className="row-between">
                        <strong className="font-mono">
                          Center {item.center} (v{item.version})
                        </strong>
                        <span className="font-mono" style={{ fontSize: 12, color: 'var(--cyan)' }}>
                          S_q {item.s_q} · O {item.o}
                        </span>
                      </div>
                      <div className="font-mono" style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                        Questions: {(item.questions || []).join(', ')}
                      </div>
                    </div>
                  ))}
                  {(!report.cover || report.cover.length === 0) && (
                    <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                      No cover set required for this verdict.
                    </p>
                  )}
                </div>
              </GlassCard>
            </div>

            {Array.isArray(report.matches) && report.matches.length > 0 && (
              <GlassCard
                title="Question Match Telemetry"
                subtitle="Per-item bank match score and observed option-permutation watermark index"
              >
                <div className="table-wrap">
                  <table className="hud-table">
                    <thead>
                      <tr>
                        <th>Leak Pos</th>
                        <th>Question ID</th>
                        <th>Classification</th>
                        <th>Match Score</th>
                        <th>Observed Perm</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.matches.map((m, idx) => (
                        <tr key={`${m.leak_pos}-${idx}`}>
                          <td className="font-mono">#{m.leak_pos}</td>
                          <td className="font-mono">{m.q_id ?? '—'}</td>
                          <td>
                            <StatusBadge
                              label={m.kind}
                              tone={
                                m.kind === 'exact'
                                  ? 'green'
                                  : m.kind === 'altered'
                                    ? 'amber'
                                    : 'red'
                              }
                            />
                          </td>
                          <td className="font-mono">{Number(m.score ?? 0).toFixed(2)}</td>
                          <td className="font-mono">
                            {m.observed_perm !== null && m.observed_perm !== undefined
                              ? `P${m.observed_perm}`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </GlassCard>
            )}
          </div>
        )}
      </div>
    </NavShell>
  );
}
