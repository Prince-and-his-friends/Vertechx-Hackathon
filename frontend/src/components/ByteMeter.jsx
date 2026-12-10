import { memo } from 'react';

/**
 * Animated byte-budget meter (GPU transform: scaleX) e.g. 116 / 200 B.
 */
export const ByteMeter = memo(function ByteMeter({
  bytes = 116,
  limit = 200,
  chars,
  label = 'Offline release payload',
}) {
  const ratio = Math.min(1, Math.max(0, bytes / limit));
  const withinBudget = bytes <= limit;

  return (
    <div className="stack-sm">
      <div className="row-between" style={{ fontSize: 12 }}>
        <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{label}</span>
        <span
          className="font-mono"
          style={{ color: withinBudget ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}
        >
          {bytes} / {limit} B{chars ? ` (${chars} chars)` : ''}
        </span>
      </div>
      <div
        className="meter-track"
        role="meter"
        aria-label={label}
        aria-valuenow={bytes}
        aria-valuemin={0}
        aria-valuemax={limit}
      >
        <div
          className="meter-fill"
          style={{
            transform: `scaleX(${ratio})`,
            background: withinBudget
              ? 'linear-gradient(90deg, var(--cyan), var(--green))'
              : 'var(--red)',
          }}
        />
      </div>
    </div>
  );
});
