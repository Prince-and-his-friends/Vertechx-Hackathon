import { memo, useEffect, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';

/** Approval progress toward a k-of-n quorum. Plays a short confirm animation when it completes. */
export const QuorumMeter = memo(function QuorumMeter({
  label,
  count = 0,
  threshold = 3,
  armedLabel = 'Armed',
  description,
}) {
  const armed = count >= threshold;
  const prevArmedRef = useRef(armed);
  const [justUnlocked, setJustUnlocked] = useState(false);

  useEffect(() => {
    if (!prevArmedRef.current && armed) {
      setJustUnlocked(true);
      const id = setTimeout(() => setJustUnlocked(false), 650);
      prevArmedRef.current = armed;
      return () => clearTimeout(id);
    }
    prevArmedRef.current = armed;
    return undefined;
  }, [armed]);

  const shown = Math.min(count, threshold);

  return (
    <div
      className={`quorum-shell ${armed ? 'quorum-shell-armed' : ''} ${justUnlocked ? 'animate-quorum-unlock' : ''}`.trim()}
    >
      <div className="quorum-head">
        <span className="quorum-label">{label}</span>
        <span className={`badge ${armed ? 'badge-green' : ''}`.trim()} aria-live="polite">
          {armed && <CheckCircle2 size={13} aria-hidden="true" />}
          {shown}/{threshold}
          {armed ? ` · ${armedLabel}` : ''}
        </span>
      </div>
      <div
        className="quorum-pips"
        role="progressbar"
        aria-valuenow={shown}
        aria-valuemin={0}
        aria-valuemax={threshold}
        aria-label={label}
      >
        {Array.from({ length: threshold }, (_, idx) => (
          <div key={idx} className={`quorum-pip ${idx < shown ? (armed ? 'armed' : 'filled') : ''}`.trim()} />
        ))}
      </div>
      {description && <p className="quorum-desc">{description}</p>}
    </div>
  );
});
