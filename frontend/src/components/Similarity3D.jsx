import { lazy, Suspense, useCallback, useState } from 'react';
import { BarsFlat } from './Chart3D.jsx';

const Similarity3DCanvas = lazy(() =>
  import('./Similarity3DCanvas.jsx').catch(() => ({ default: SimilarityFlat })),
);

const canTryWebGL = () => typeof window !== 'undefined' && 'WebGLRenderingContext' in window;

export function SimilarityFlat({ histogram = [], thresholdPct = 25, height = 310, ariaLabel }) {
  const bins = histogram.slice(0, 14);
  const cols = bins.map((b) => `${b.shared}q`);
  const vals = [bins.map((b) => Number(((b.shared / 90) * 100).toFixed(1)))];
  return (
    <BarsFlat
      rows={['Max Overlap %']}
      cols={cols.length ? cols : ['0q']}
      values={cols.length ? vals : [[0]]}
      yMax={Math.max(30, thresholdPct + 5)}
      threshold={thresholdPct}
      thresholdLabel={`Cap ${thresholdPct}%`}
      format={(v) => `${v}%`}
      height={height}
      ariaLabel={ariaLabel}
    />
  );
}

/** Genuine Three.js 3D Pairwise Paper Similarity explorer over 499,500 comparisons. */
export function Similarity3D({
  blocks = [],
  nBlocks = 50,
  metric = 'overlap',
  thresholdPct = 25,
  singlePaperData = null,
  viewMode = 'matrix',
  histogram = [],
  height = 310,
  onSelectPair,
  ariaLabel,
}) {
  const [failed, setFailed] = useState(false);
  const handleUnsupported = useCallback(() => setFailed(true), []);
  const flat = failed || !canTryWebGL();

  const legend = [
    { label: 'Version 1 peers', color: '#38bdf8' },
    { label: 'Version 2 peers', color: '#8f9cff' },
    { label: 'Disjoint cross-version (0%)', color: '#1e293b' },
    { label: `Exceeds ${thresholdPct}%`, color: '#f0555b' },
    { label: `Threshold ${thresholdPct}%`, color: '#f2a93b' },
  ];

  return (
    <div className="chart3d-wrap">
      {flat ? (
        <SimilarityFlat histogram={histogram} thresholdPct={thresholdPct} height={height} ariaLabel={ariaLabel} />
      ) : (
        <Suspense fallback={<div className="chart3d chart3d-pending" style={{ height }} aria-hidden="true" />}>
          <Similarity3DCanvas
            blocks={blocks}
            nBlocks={nBlocks}
            metric={metric}
            thresholdPct={thresholdPct}
            singlePaperData={singlePaperData}
            viewMode={viewMode}
            height={height}
            onSelectPair={onSelectPair}
            onUnsupported={handleUnsupported}
            ariaLabel={ariaLabel}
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
