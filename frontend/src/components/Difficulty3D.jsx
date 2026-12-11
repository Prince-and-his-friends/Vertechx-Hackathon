import { lazy, Suspense, useCallback, useState } from 'react';
import { BarsFlat } from './Chart3D.jsx';

const Difficulty3DCanvas = lazy(() =>
  import('./Difficulty3DCanvas.jsx').catch(() => ({ default: DifficultyFlat })),
);

const canTryWebGL = () => typeof window !== 'undefined' && 'WebGLRenderingContext' in window;

export function DifficultyFlat({ grid, height = 300, ariaLabel }) {
  const rows = grid?.teacher_labels || ['Easy (1)', 'Medium (2)', 'Hard (3)'];
  const cols = grid?.bin_labels || [];
  const counts = grid?.counts || [];
  const maxVal = Math.max(10, ...counts.flat());
  return (
    <BarsFlat
      rows={rows}
      cols={cols}
      values={counts}
      yMax={maxVal}
      threshold={maxVal * 0.7}
      thresholdLabel="Count peak"
      format={String}
      height={height}
      ariaLabel={ariaLabel}
    />
  );
}

/** Genuine interactive Three.js 3D distribution & 3,000-question scatter explorer. */
export function Difficulty3D({ mode = 'columns', onSelectQuestion, height = 300, ...props }) {
  const [failed, setFailed] = useState(false);
  const handleUnsupported = useCallback(() => setFailed(true), []);
  const flat = failed || !canTryWebGL();

  const legend = [
    { label: 'Aligned classification', color: '#38bdf8' },
    { label: 'Mild drift', color: '#8f9cff' },
    { label: 'Manual review flagged', color: '#f0555b' },
    { label: 'Ideal agreement plane (Y = X)', color: '#f2a93b' },
  ];

  return (
    <div className="chart3d-wrap">
      {flat ? (
        <DifficultyFlat {...props} height={height} />
      ) : (
        <Suspense fallback={<div className="chart3d chart3d-pending" style={{ height }} aria-hidden="true" />}>
          <Difficulty3DCanvas
            {...props}
            mode={mode}
            height={height}
            onSelectQuestion={onSelectQuestion}
            onUnsupported={handleUnsupported}
          />
        </Suspense>
      )}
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
    </div>
  );
}
