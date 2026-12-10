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
 * Compact 8-stage ceremony lifecycle rail so judges see the current state at a glance.
 */
export const StatePipeline = memo(function StatePipeline({ currentState = 'INIT' }) {
  const activeIdx = STAGES.indexOf(currentState);

  return (
    <div className="pipeline" aria-label="Exam lifecycle stages">
      {STAGES.map((stage, idx) => {
        const done = activeIdx > idx;
        const active = activeIdx === idx;
        return (
          <div
            key={stage}
            className={`pipeline-step ${done ? 'done' : ''} ${active ? 'active' : ''}`.trim()}
            aria-current={active ? 'step' : undefined}
          >
            <span className="pipeline-dot">
              {done ? <Check size={11} strokeWidth={3} /> : idx + 1}
            </span>
            <span className="pipeline-label">{stage}</span>
          </div>
        );
      })}
    </div>
  );
});
