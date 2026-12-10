import { memo } from 'react';

/** Size of the signed release token against its budget (it must fit one SMS). */
export const ByteMeter = memo(function ByteMeter({ bytes = 116, limit = 200, chars, label = 'Token size' }) {
  const ratio = Math.min(1, Math.max(0, bytes / limit));
  const withinBudget = bytes <= limit;

  return (
    <div className="stack-sm">
      <div className="row-between" style={{ fontSize: 13 }}>
        <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
        <span className="tabular" style={{ color: withinBudget ? 'var(--green)' : 'var(--red)', fontWeight: 600 }}>
          {bytes} / {limit} B{chars ? ` · ${chars} chars` : ''}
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
          style={{ width: `${ratio * 100}%`, background: withinBudget ? 'var(--green)' : 'var(--red)' }}
        />
      </div>
    </div>
  );
});
