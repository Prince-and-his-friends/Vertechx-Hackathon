import { memo } from 'react';

const STATE_TONES = {
  INIT: 'badge',
  BANK_LOCKED: 'badge-violet',
  PAPERS_SEALED: 'badge-violet',
  MERKLE_ANCHORED: 'badge-cyan',
  QUORUM_ARMED: 'badge-amber',
  RELEASE_OPEN: 'badge-green',
  EXAM_CLOSED: 'badge-cyan',
  AUDIT_DONE: 'badge-green',
  HIGH: 'badge-green',
  MEDIUM: 'badge-amber',
  LOW: 'badge-red',
  SINGLE_SOURCE: 'badge-cyan',
  MIXED_SOURCES: 'badge-violet',
  SETTER_SIDE_LEAK: 'badge-amber',
  LIKELY_FABRICATED: 'badge-red',
  INCONCLUSIVE: 'badge',
};

/**
 * Semantic status/state pill with optional pulsing live indicator.
 */
export const StatusBadge = memo(function StatusBadge({
  label,
  tone,
  pulse = false,
  className = '',
}) {
  const resolvedTone = tone ? `badge-${tone}` : STATE_TONES[label] || 'badge';

  return (
    <span className={`badge ${resolvedTone} ${className}`.trim()}>
      {pulse && (
        <span
          className="live-dot"
          style={{ backgroundColor: 'currentColor' }}
          aria-hidden="true"
        />
      )}
      <span>{label}</span>
    </span>
  );
});
