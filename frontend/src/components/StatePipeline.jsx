import { memo } from 'react';
import { Check } from 'lucide-react';
import { humanize } from '../lib/labels.js';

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
 * Eight-stage exam lifecycle stepper. Labels are plain language; the backend id is kept
 * in data-state and the tooltip.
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
            data-state={stage}
            title={stage}
          >
            <span className="pipeline-dot">
              {done ? <Check size={11} strokeWidth={3} /> : idx + 1}
            </span>
            <span className="pipeline-label">{humanize(stage)}</span>
          </div>
        );
      })}
    </div>
  );
});
