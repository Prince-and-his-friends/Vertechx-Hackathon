import { memo, useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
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
import { GlassCard } from './GlassCard.jsx';
import { Skeleton } from './Skeleton.jsx';
import { StatusBadge } from './StatusBadge.jsx';

/**
 * Lazy-loaded Recharts visualizations for IRT balance and setter exposure (≤ 6 cap).
 */
const FairnessCharts = memo(function FairnessCharts({ fairness, activeVersion = 1 }) {
  const [exposureVersion, setExposureVersion] = useState(null);
  const shownVersion = exposureVersion ?? activeVersion;

  const irtChartData = useMemo(() => {
    const v1 = fairness?.versions?.['1']?.theta;
    const v2 = fairness?.versions?.['2']?.theta;
    const sens = fairness?.sensitivity?.worst;
    if (!v1) return [];
    return ['-1', '0', '1'].map((theta) => ({
      theta: `θ = ${theta}`,
      v1Min: v1[theta]?.min ?? 0,
      v1Max: v1[theta]?.max ?? 0,
      v1Spread: v1[theta]?.spread ?? 0,
      v2Min: v2?.[theta]?.min ?? 0,
      v2Max: v2?.[theta]?.max ?? 0,
      v2Spread: v2?.[theta]?.spread ?? 0,
      sensWorst: sens?.[theta] ?? null,
    }));
  }, [fairness]);

  const maxSpread = useMemo(() => {
    const spreads = irtChartData.flatMap((d) => [d.v1Spread, d.v2Spread]);
    return spreads.length ? Math.max(...spreads) : 0;
  }, [irtChartData]);

  const setterChartData = useMemo(() => {
    const list = fairness?.setter_exposure?.[String(shownVersion)] || [];
    return list.map((item) => ({
      setter: `S${item.setter}`,
      max: item.max_in_any_paper,
    }));
  }, [fairness, shownVersion]);

  return (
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
                    {fairness?.sensitivity?.worst && <th>Sensitivity</th>}
                  </tr>
                </thead>
                <tbody>
                  {irtChartData.map((row) => (
                    <tr key={row.theta}>
                      <td className="font-mono">{row.theta}</td>
                      <td className="font-mono">{row.v1Min.toFixed(2)}–{row.v1Max.toFixed(2)}</td>
                      <td
                        className="font-mono"
                        style={{
                          color: row.v1Spread <= 0.5 ? 'var(--green)' : 'var(--red)',
                          fontWeight: 700,
                        }}
                      >
                        {row.v1Spread.toFixed(2)}
                      </td>
                      <td className="font-mono">{row.v2Min.toFixed(2)}–{row.v2Max.toFixed(2)}</td>
                      <td
                        className="font-mono"
                        style={{
                          color: row.v2Spread <= 0.5 ? 'var(--green)' : 'var(--red)',
                          fontWeight: 700,
                        }}
                      >
                        {row.v2Spread.toFixed(2)}
                      </td>
                      {fairness?.sensitivity?.worst && (
                        <td className="font-mono" style={{ color: '#c4b5fd', fontWeight: 600 }}>
                          {row.sensWorst !== null ? Number(row.sensWorst).toFixed(2) : '—'}
                        </td>
                      )}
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
        title={`Setter Exposure (v${shownVersion})`}
        subtitle="Maximum questions contributed by any setter to a single paper (hard cap = 6)"
        icon={BarChart3}
        actions={
          <div className="row-wrap">
            {[1, 2].map((v) => (
              <button
                key={v}
                type="button"
                className={`btn btn-sm ${shownVersion === v ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setExposureVersion(v)}
              >
                v{v}
              </button>
            ))}
          </div>
        }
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
  );
});

export default FairnessCharts;
