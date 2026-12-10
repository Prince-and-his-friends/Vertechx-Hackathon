import { memo, useMemo, useState } from 'react';
import { Chart3D } from './Chart3D.jsx';
import { DEFAULT_COLORS } from './chartUtils.js';
import { GlassCard } from './GlassCard.jsx';
import { Skeleton } from './Skeleton.jsx';
import { StatusBadge } from './StatusBadge.jsx';

const THETAS = ['-1', '0', '1'];
const ABILITY = ['Low ability', 'Average', 'High ability'];
const VERSIONS = ['Version 1', 'Version 2'];
const SPREAD_TARGET = 0.5;
const SETTER_LIMIT = 6;
const fmt2 = (v) => Number(v).toFixed(2);
const fmtInt = (v) => String(Math.round(Number(v)));

function legendFor(activeVersion, anyOver, overLabel) {
  const items = VERSIONS.map((label, i) => ({
    label: activeVersion === i + 1 ? `${label} (in use)` : label,
    color: DEFAULT_COLORS[i],
  }));
  if (anyOver) items.push({ label: overLabel, color: 'var(--red)' });
  return items;
}

/** Fairness evidence for the current epoch: difficulty balance and setter exposure. */
const FairnessCharts = memo(function FairnessCharts({ fairness, activeVersion = 1 }) {
  const [exposureVersion, setExposureVersion] = useState(null);
  const shownVersion = exposureVersion ?? activeVersion;

  const balance = useMemo(() => {
    const versions = fairness?.versions;
    if (!versions?.['1']?.theta) return null;
    const cells = ['1', '2'].map((v) => THETAS.map((t) => versions?.[v]?.theta?.[t] ?? null));
    const values = cells.map((row) => row.map((cell) => Number(cell?.spread ?? 0)));
    const maxSpread = Math.max(...values.flat());
    const worstBy = fairness?.sensitivity?.worst || null;
    const worst = worstBy ? Math.max(...Object.values(worstBy).map(Number)) : null;
    return {
      cells,
      values,
      maxSpread,
      worstBy,
      worst,
      runs: fairness?.sensitivity?.runs,
      yMax: Math.ceil(Math.max(0.6, maxSpread * 1.15) * 10) / 10,
    };
  }, [fairness]);

  const exposure = useMemo(() => {
    const lists = ['1', '2'].map((v) => fairness?.setter_exposure?.[v] || []);
    const n = Math.max(lists[0].length, lists[1].length);
    if (!n) return null;
    const padded = lists.map((list) => Array.from({ length: n }, (_, i) => list[i] ?? null));
    const values = padded.map((list) => list.map((item) => Number(item?.max_in_any_paper ?? 0)));
    return {
      values,
      cols: Array.from({ length: n }, (_, i) => String(i + 1)),
      colLabels: padded.map((list) => list.map((item) => (item ? `S${item.setter}` : ''))),
      highest: values.map((row) => Math.max(...row)),
      yMax: Math.max(8, Math.ceil(Math.max(...values.flat()) * 1.2)),
    };
  }, [fairness]);

  const shownIdx = shownVersion - 1;
  const shownHighest = exposure?.highest[shownIdx] ?? 0;
  const atHighest = exposure
    ? exposure.colLabels[shownIdx].filter((_, i) => exposure.values[shownIdx][i] === shownHighest && shownHighest > 0)
    : [];

  return (
    <div className="grid-hud grid-hud-2">
      <GlassCard
        title="Difficulty balance"
        subtitle="How much the expected score differs between papers, for students of each ability level. Lower is fairer."
        actions={
          balance && (
            <div className="row-wrap">
              <StatusBadge
                label={`Max spread ${fmt2(balance.maxSpread)}`}
                tone={balance.maxSpread <= SPREAD_TARGET ? 'green' : 'red'}
              />
              {balance.worst != null && (
                <StatusBadge label={`Worst case ${fmt2(balance.worst)} (${balance.runs} runs)`} tone="cyan" />
              )}
            </div>
          )
        }
      >
        {balance ? (
          <div className="stack-md">
            <Chart3D
              rows={VERSIONS}
              cols={ABILITY}
              values={balance.values}
              yMax={balance.yMax}
              threshold={SPREAD_TARGET}
              thresholdLabel="Target 0.50"
              format={fmt2}
              overLabel="above target"
              height={260}
              legend={legendFor(activeVersion, balance.maxSpread > SPREAD_TARGET, 'Above target')}
              ariaLabel={`Expected-score spread by ability for both versions. Highest ${fmt2(balance.maxSpread)}; target 0.50 or less.`}
            />
            <details className="chart-data">
              <summary>Show data</summary>
              <div className="table-wrap">
                <table className="hud-table">
                  <thead>
                    <tr>
                      <th scope="col">Ability</th>
                      <th scope="col">Version 1 range</th>
                      <th scope="col">Spread</th>
                      <th scope="col">Version 2 range</th>
                      <th scope="col">Spread</th>
                      {balance.worstBy && <th scope="col">Worst case</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {THETAS.map((theta, i) => (
                      <tr key={theta}>
                        <th scope="row">
                          {ABILITY[i]} <span className="muted">(θ {theta === '1' ? '+1' : theta.replace('-', '−')})</span>
                        </th>
                        {balance.cells.map((row, v) => (
                          <SpreadCells key={v} cell={row[i]} />
                        ))}
                        {balance.worstBy && (
                          <td className="tabular">
                            {balance.worstBy[theta] != null ? fmt2(balance.worstBy[theta]) : '–'}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {balance.worstBy && (
                <p className="chart-note">
                  Worst case is the largest spread over {balance.runs} runs with every question&apos;s difficulty shifted
                  by up to ±0.5.
                </p>
              )}
            </details>
          </div>
        ) : (
          <Skeleton lines={4} height={24} />
        )}
      </GlassCard>

      <GlassCard
        title="Setter exposure"
        subtitle="The most questions any one setter contributed to a single paper. The limit is 6."
        actions={
          <div className="segmented" role="group" aria-label="Version shown">
            {[1, 2].map((v) => (
              <button
                key={v}
                type="button"
                className={shownVersion === v ? 'active' : ''}
                aria-pressed={shownVersion === v}
                onClick={() => setExposureVersion(v)}
              >
                Version {v}
              </button>
            ))}
          </div>
        }
      >
        {exposure ? (
          <div className="stack-md">
            <Chart3D
              rows={VERSIONS}
              cols={exposure.cols}
              colLabels={exposure.colLabels}
              values={exposure.values}
              yMax={exposure.yMax}
              threshold={SETTER_LIMIT}
              thresholdLabel="Limit 6"
              format={fmtInt}
              overLabel="over the limit"
              highlightRow={shownIdx}
              height={260}
              legend={legendFor(activeVersion, Math.max(...exposure.highest) > SETTER_LIMIT, 'Over the limit')}
              ariaLabel={`Questions per setter in one paper, version ${shownVersion}. Highest ${shownHighest}; limit 6.`}
            />
            <p className="chart-note">
              Version {shownVersion}: highest is {shownHighest} of {SETTER_LIMIT}
              {atHighest.length > 0 && atHighest.length <= 4 ? ` (${atHighest.join(', ')})` : ''}.
            </p>
          </div>
        ) : (
          <Skeleton lines={4} height={24} />
        )}
      </GlassCard>
    </div>
  );
});

function SpreadCells({ cell }) {
  if (!cell) {
    return (
      <>
        <td>–</td>
        <td>–</td>
      </>
    );
  }
  const ok = Number(cell.spread) <= SPREAD_TARGET;
  return (
    <>
      <td className="tabular">
        {fmt2(cell.min)} to {fmt2(cell.max)}
      </td>
      <td className="tabular" style={{ color: ok ? 'var(--green)' : 'var(--red)', fontWeight: 600 }}>
        {fmt2(cell.spread)}
      </td>
    </>
  );
}

export default FairnessCharts;
