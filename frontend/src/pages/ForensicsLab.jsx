import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  analyzeLeak,
  closeArchive,
  getAuthSession,
  getForensicsPresets,
  getStatus,
  setTamperMode,
} from '../services/api.js';
import { ErrorBanner } from '../components/ErrorBanner.jsx';
import { GlassCard } from '../components/GlassCard.jsx';
import { HashText } from '../components/HashText.jsx';
import { NavShell } from '../components/NavShell.jsx';
import { QuorumMeter } from '../components/QuorumMeter.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { humanize } from '../lib/labels.js';
import { usePageTitle } from '../lib/usePageTitle.js';

const PRIMARY_PRESET_IDS = ['clean', 'altered', 'collusion_2', 'fabricated'];
const FALLBACK_PRESETS = [
  { id: 'clean', name: 'Clean' },
  { id: 'altered', name: 'Altered' },
  { id: 'collusion_2', name: '2-Center Collusion' },
  { id: 'fabricated', name: 'Fabricated' },
];
const TAMPER_MODES = [
  { id: 'off', label: 'Off' },
  { id: 'paper_questions', label: 'Edit questions' },
  { id: 'ciphertext', label: 'Edit ciphertext' },
];
const fmt2 = (v) => Number(v ?? 0).toFixed(2);
const fmt1 = (v) => Number(v ?? 0).toFixed(1);
const TOP_CANDIDATES = 5;

export default function ForensicsLab() {
  usePageTitle('Leak tracing');
  const [status, setStatus] = useState(null);
  const [presets, setPresets] = useState([]);
  const [leakText, setLeakText] = useState('');
  const [selectedExtraPreset, setSelectedExtraPreset] = useState('');
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [snapshotMode, setSnapshotMode] = useState(false);
  const [showAllCandidates, setShowAllCandidates] = useState(false);

  const session = getAuthSession();
  const hasAnalyst = Boolean(session.token) && (session.role === 'analyst' || session.role === 'admin');
  const isAdmin = Boolean(session.token) && session.role === 'admin';

  const loadData = useCallback(async () => {
    try {
      setStatus(await getStatus());
    } catch (err) {
      setError(err);
    }
    if (hasAnalyst) {
      try {
        setPresets(await getForensicsPresets());
      } catch {
        // Samples fall back to the built-in list.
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
      setShowAllCandidates(false);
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
      if (!res.ok) throw new Error('No saved snapshot is available.');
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
  const tamperOn = Boolean(status?.tamper && status.tamper !== 'off');

  return (
    <NavShell
      rightMeta={
        <div className="row-wrap">
          {snapshotMode && <StatusBadge label="SNAPSHOT (not live)" tone="amber" />}
          {status && (
            <StatusBadge
              label={status.archive_open ? 'Archive open' : 'Archive sealed'}
              tone={status.archive_open ? 'green' : 'amber'}
            />
          )}
          {tamperOn && <StatusBadge label="Tamper drill on" tone="red" />}
        </div>
      }
    >
      <header className="page-header">
        <div>
          <h1 className="page-title">Leak tracing</h1>
          <p className="page-desc">Match leaked questions to the paper copy they came from.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={handleLoadSnapshot}>
            Load snapshot
          </button>
        </div>
      </header>

      <div className="disclaimer-strip" role="note">
        <ShieldAlert size={18} style={{ flexShrink: 0 }} aria-hidden="true" />
        <span>A result names a paper copy, never a guilty person.</span>
      </div>

      {snapshotMode && (
        <div className="banner banner-warn row-between">
          <span>
            <strong>SNAPSHOT (not live).</strong> This result is saved data, not a live analysis.
          </span>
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

      <ErrorBanner error={error} onDismiss={() => setError(null)} />
      {error?.code === 'ARCHIVE_CLOSED' && (
        <div className="row-wrap">
          <Link to="/trustee" className="btn btn-sm">
            Go to trustee approvals
          </Link>
        </div>
      )}

      <div className={isAdmin ? 'grid-hud grid-hud-2' : 'grid-hud'}>
        <GlassCard
          title="Archive"
          subtitle={
            status?.archive_open
              ? 'Open in memory. Leak matching is available.'
              : 'Sealed. It opens after 3 of the 5 trustees approve.'
          }
          actions={
            <div className="row-wrap">
              <button type="button" className="btn btn-sm btn-ghost" onClick={loadData}>
                Refresh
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
            label="Archive"
            count={status?.quorum?.archive ?? 0}
            threshold={status?.threshold ?? 3}
            armedLabel="Open"
          />
        </GlassCard>

        {isAdmin && (
          <GlassCard
            title="Tamper drill"
            subtitle="Simulates an attacker editing center 7's version 1 paper after sealing. Integrity is checked before any match is reported."
          >
            <div className="stack-md">
              <div className="segmented" role="group" aria-label="Tamper drill">
                {TAMPER_MODES.map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    className={(status?.tamper ?? 'off') === mode.id ? 'active' : ''}
                    aria-pressed={(status?.tamper ?? 'off') === mode.id}
                    onClick={() => handleTamper(mode.id)}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
              {tamperOn && (
                <p className="banner banner-error" style={{ margin: 0 }}>
                  Drill is on. Run any sample below to see the integrity check stop the analysis.
                </p>
              )}
            </div>
          </GlassCard>
        )}
      </div>

      <GlassCard title="Trace a leak" subtitle="Paste the leaked text, or run a prepared sample.">
        <div className="stack-md">
          <div>
            <span className="field-label">Samples</span>
            <div className="row-wrap">
              {(primaryPresets.length ? primaryPresets : FALLBACK_PRESETS).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="btn btn-sm"
                  disabled={!hasAnalyst || busy}
                  onClick={() => runAnalysis({ preset: preset.id })}
                  title={preset.description}
                >
                  {preset.name}
                </button>
              ))}
            </div>
          </div>

          {extraPresets.length > 0 && (
            <div className="row-wrap" style={{ alignItems: 'flex-end' }}>
              <div style={{ flex: '1 1 260px', maxWidth: 400 }}>
                <label className="field-label" htmlFor="more-presets">
                  More samples
                </label>
                <select
                  id="more-presets"
                  className="select"
                  value={selectedExtraPreset}
                  onChange={(e) => setSelectedExtraPreset(e.target.value)}
                >
                  <option value="">Choose a sample…</option>
                  {extraPresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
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
                Run sample
              </button>
            </div>
          )}

          <div>
            <label className="field-label" htmlFor="leak-textarea">
              Leaked text
            </label>
            <textarea
              id="leak-textarea"
              className="textarea"
              placeholder="Paste the leaked question stems and options"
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
              {busy ? 'Analyzing…' : 'Analyze'}
            </button>
          </div>
        </div>
      </GlassCard>

      {report && (
        <>
          <div className="banner banner-success row-wrap" role="status">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>Integrity verified against the published root.</span>
            <HashText value={report.merkle?.root} label="Root" />
          </div>

          <GlassCard
            title="Result"
            actions={
              <div className="row-wrap">
                <StatusBadge label={report.verdict} />
                {report.tier && (
                  <StatusBadge
                    label={`Confidence: ${humanize(report.tier)}`}
                    tone={report.tier === 'HIGH' ? 'green' : report.tier === 'MEDIUM' ? 'amber' : 'red'}
                  />
                )}
              </div>
            }
          >
            <div className="stack-md">
              <div className="grid-kpis">
                <div className="kpi-box">
                  <div className="kpi-label">Evidence gap to runner-up</div>
                  <div className="kpi-value">{fmt2(report.gap)}</div>
                  <div className="kpi-sub">A separation score, not a probability of guilt</div>
                </div>
                <div className="kpi-box">
                  <div className="kpi-label">Leaked questions</div>
                  <div className="kpi-value">{report.summary?.leaked ?? 0}</div>
                </div>
                <div className="kpi-box">
                  <div className="kpi-label">Exact / altered</div>
                  <div className="kpi-value">
                    {report.summary?.exact ?? 0} / {report.summary?.altered ?? 0}
                  </div>
                </div>
                <div className="kpi-box">
                  <div className="kpi-label">Not in the bank</div>
                  <div className="kpi-value">{report.summary?.unmatched ?? 0}</div>
                </div>
              </div>

              {report.setter_flag?.raised && (
                <div className="banner banner-warn">
                  Many matched questions come from setter <strong>{report.setter_flag.setter}</strong> across several
                  paper copies. The leak may be on the setter side.
                </div>
              )}

              {Array.isArray(report.notes) && report.notes.length > 0 && (
                <ul className="result-notes">
                  {report.notes.map((n, idx) => (
                    <li key={idx}>{n}</li>
                  ))}
                </ul>
              )}
            </div>
          </GlassCard>

          <div className="grid-hud grid-hud-2">
            <GlassCard title="Likely source papers" subtitle="Ranked by question similarity and answer-order watermark.">
              <ol className="rank-list">
                {(report.candidates || []).slice(0, showAllCandidates ? undefined : TOP_CANDIDATES).map((cand, idx) => (
                  <li key={`${cand.center}-${cand.version}-${idx}`} className="rank-item">
                    <div>
                      <strong>
                        Center {cand.center} · version {cand.version}
                      </strong>
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        {cand.matched} matched · similarity {fmt1(cand.s_q)} · answer order {fmt1(cand.o)}
                      </div>
                    </div>
                    <span className="badge tabular">Score {fmt1(cand.score)}</span>
                  </li>
                ))}
              </ol>
              {(report.candidates || []).length > TOP_CANDIDATES && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ marginTop: 10 }}
                  aria-expanded={showAllCandidates}
                  onClick={() => setShowAllCandidates((v) => !v)}
                >
                  {showAllCandidates ? `Show top ${TOP_CANDIDATES}` : `Show all ${report.candidates.length}`}
                </button>
              )}
              {(!report.candidates || report.candidates.length === 0) && (
                <p className="muted" style={{ margin: 0 }}>
                  No paper matches.
                </p>
              )}
            </GlassCard>

            <GlassCard title="Fewest papers that explain the leak" subtitle="Each leaked question is assigned to one copy.">
              <div className="stack-sm">
                {(report.cover || []).map((item, idx) => (
                  <div key={`${item.center}-${item.version}-${idx}`} className="rank-item">
                    <div>
                      <strong>
                        Center {item.center} · version {item.version}
                      </strong>
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        Questions {(item.questions || []).join(', ')}
                      </div>
                    </div>
                    <span className="muted tabular" style={{ fontSize: 12.5 }}>
                      similarity {fmt1(item.s_q)} · order {fmt1(item.o)}
                    </span>
                  </div>
                ))}
                {(!report.cover || report.cover.length === 0) && (
                  <p className="muted" style={{ margin: 0 }}>
                    Not needed for this result.
                  </p>
                )}
              </div>
            </GlassCard>
          </div>

          {Array.isArray(report.matches) && report.matches.length > 0 && (
            <GlassCard title="Question matches">
              <details className="chart-data">
                <summary>Show {report.matches.length} matches</summary>
                <div className="table-wrap">
                  <table className="hud-table">
                    <thead>
                      <tr>
                        <th scope="col">Position</th>
                        <th scope="col">Question</th>
                        <th scope="col">Match</th>
                        <th scope="col">Score</th>
                        <th scope="col">Answer order</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.matches.map((m, idx) => (
                        <tr key={`${m.leak_pos}-${idx}`}>
                          <td className="tabular">{m.leak_pos}</td>
                          <td className="tabular">{m.q_id ?? '–'}</td>
                          <td>
                            <StatusBadge
                              label={m.kind}
                              tone={m.kind === 'exact' ? 'green' : m.kind === 'altered' ? 'amber' : 'red'}
                            />
                          </td>
                          <td className="tabular">{fmt2(m.score)}</td>
                          <td className="tabular">
                            {m.observed_perm !== null && m.observed_perm !== undefined ? m.observed_perm : '–'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </GlassCard>
          )}
        </>
      )}
    </NavShell>
  );
}
