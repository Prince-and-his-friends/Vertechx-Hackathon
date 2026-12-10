import { memo } from 'react';
import { Check } from 'lucide-react';

const STAGES = [
  'INIT',
  'BANK_LOCKED',
  'PAPERS_SEALED',
  'MERKLE_ANCHORED',
  'QUORUM_ARMED',
  'RELEASE_OPEN',
  'EXAM_CLOSED',
  'AUDIT_DONE',
];

/**
 * Compact 8-stage ceremony lifecycle pipeline so judges see the current state at a glance.
 */
export const StatePipeline = memo(function StatePipeline({ currentState = 'INIT' }) {
  const activeIdx = STAGES.indexOf(currentState);

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
        gap: 8,
        marginTop: 12,
      }}
      aria-label="Exam lifecycle stages"
    >
      {STAGES.map((stage, idx) => {
        const done = activeIdx > idx;
        const active = activeIdx === idx;
        return (
          <div
            key={stage}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 10px',
              borderRadius: 9,
              fontSize: 11,
              fontWeight: 600,
              fontFamily: 'var(--font-mono)',
              border: active
                ? '1px solid var(--cyan)'
                : done
                  ? '1px solid var(--border-green)'
                  : '1px solid rgba(148, 163, 184, 0.16)',
              background: active
                ? 'rgba(34, 211, 238, 0.14)'
                : done
                  ? 'rgba(16, 185, 129, 0.08)'
                  : 'rgba(5, 8, 22, 0.45)',
              color: active
                ? '#ecfeff'
                : done
                  ? '#6ee7b7'
                  : 'var(--text-muted)',
              transition: 'border-color 220ms ease, background-color 220ms ease',
            }}
          >
            <span
              style={{
                width: 16,
                height: 16,
                borderRadius: 999,
                display: 'inline-grid',
                placeItems: 'center',
                fontSize: 10,
                flexShrink: 0,
                background: active
                  ? 'var(--cyan)'
                  : done
                    ? 'var(--green)'
                    : 'rgba(148, 163, 184, 0.2)',
                color: active || done ? '#050816' : 'var(--text-secondary)',
              }}
            >
              {done ? <Check size={11} strokeWidth={3} /> : idx + 1}
            </span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {stage}
            </span>
          </div>
        );
      })}
    </div>
  );
});
