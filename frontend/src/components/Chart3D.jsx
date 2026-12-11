import { lazy, Suspense, useState } from 'react';
import { DEFAULT_COLORS, niceTicks } from './chartUtils.js';

/**
 * Flat HTML column chart with the same props as the 3D chart. Used when WebGL is missing,
 * when the 3D chunk cannot load (offline), and for server-side rendering in tests.
 */
export function BarsFlat({
  rows,
  cols,
  colLabels,
  values,
  yMax,
  threshold,
  thresholdLabel,
  format = String,
  tickFormat,
  overLabel,
  highlightRow = null,
  height = 280,
  colors = DEFAULT_COLORS,
  ariaLabel,
}) {
  const labelsFor = colLabels ? colLabels[highlightRow ?? 0] ?? cols : cols;
  const step = cols.length > 12 ? Math.ceil(cols.length / 10) : 1;
  const pct = (v) => `${Math.max(0, Math.min(100, (v / yMax) * 100))}%`;
  return (
    <div className="bars-flat" style={{ height }} role="img" aria-label={ariaLabel}>
      <div className="bars-flat-plot">
        {niceTicks(yMax).map((t) => (
          <div key={t} className="bars-flat-tick" style={{ bottom: pct(t) }}>
            <span>{(tickFormat || format)(t)}</span>
          </div>
        ))}
        <div className="bars-flat-threshold" style={{ bottom: pct(threshold) }}>
          <span>{thresholdLabel}</span>
        </div>
        {cols.map((_, c) => (
          <div className="bars-flat-group" key={c}>
            {rows.map((row, r) => {
              const v = Number(values?.[r]?.[c] ?? 0);
              const over = v > threshold;
              const dim = highlightRow != null && highlightRow !== r;
              return (
                <span
                  key={row}
                  className={`bars-flat-bar${dim ? ' dim' : ''}`}
                  title={`${row} · ${(colLabels?.[r] ?? cols)[c]}: ${format(v)}${over && overLabel ? ` · ${overLabel}` : ''}`}
                  style={{ height: pct(v), background: over ? 'var(--red)' : colors[r % colors.length] }}
                />
              );
            })}
          </div>
        ))}
      </div>
      <div className="bars-flat-axis" aria-hidden="true">
        {labelsFor.map((label, c) => (
          <span key={c}>{c % step === 0 ? label : ''}</span>
        ))}
      </div>
    </div>
  );
}

const Bars3D = lazy(() => import('./Bars3D.jsx').catch(() => ({ default: BarsFlat })));

const canTryWebGL = () => typeof window !== 'undefined' && 'WebGLRenderingContext' in window;

/** 3D bar chart when the browser can draw it, flat columns otherwise, with a legend row. */
export function Chart3D({ legend = [], ...props }) {
  const [failed, setFailed] = useState(false);
  const flat = failed || !canTryWebGL();
  return (
    <div className="chart3d-wrap">
      {flat ? (
        <BarsFlat {...props} />
      ) : (
        <Suspense
          fallback={<div className="chart3d chart3d-pending" style={{ height: props.height ?? 280 }} aria-hidden="true" />}
        >
          <Bars3D {...props} onUnsupported={() => setFailed(true)} />
        </Suspense>
      )}
      {(legend.length > 0 || !flat) && (
        <div className="chart3d-footer">
          <div className="chart3d-legend">
            {legend.map(({ label, color }) => (
              <span key={label}>
                <i className="chart3d-swatch" style={{ background: color }} aria-hidden="true" />
                {label}
              </span>
            ))}
          </div>
          {!flat && <span className="chart3d-hint">Drag to rotate · scroll / + − to zoom · double-click to reset</span>}
        </div>
      )}
    </div>
  );
}
