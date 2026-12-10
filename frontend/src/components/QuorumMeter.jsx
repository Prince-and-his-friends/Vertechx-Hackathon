import { memo, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Shield } from 'lucide-react';

/**
 * Animated 0..threshold quorum progress meter.
 * Plays the unlock glow transition when crossing into the armed state (2/3 -> 3/3).
 */
export const QuorumMeter = memo(function QuorumMeter({
  label,
  count = 0,
  threshold = 3,
  armedLabel = 'ARMED',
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

  const pips = Array.from({ length: threshold }, (_, idx) => idx < count);

  return (
    <div
      className={`quorum-shell ${armed ? 'quorum-shell-armed' : ''} ${
        justUnlocked ? 'animate-quorum-unlock' : ''
      }`.trim()}
    >
      <div className="row-between">
        <div className="row-wrap" style={{ gap: 6 }}>
          {armed ? (
            <CheckCircle2 size={16} style={{ color: 'var(--green)' }} />
          ) : (
            <Shield size={16} style={{ color: 'var(--cyan)' }} />
          )}
          <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>
        </div>
        <span
          className={`badge ${armed ? 'badge-green' : 'badge-cyan'} font-mono`}
          aria-live="polite"
        >
          {count}/{threshold} {armed ? `· ${armedLabel}` : ''}
        </span>
      </div>

      {description && (
        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>{description}</p>
      )}

      <div className="quorum-pips" role="progressbar" aria-valuenow={count} aria-valuemin={0} aria-valuemax={threshold} aria-label={label}>
        {pips.map((filled, idx) => (
          <div
            key={idx}
            className={`quorum-pip ${filled ? (armed ? 'armed' : 'filled') : ''}`.trim()}
          />
        ))}
      </div>
    </div>
  );
});
