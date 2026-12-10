import { memo } from 'react';

export const Skeleton = memo(function Skeleton({ lines = 3, height = 16 }) {
  return (
    <div className="stack-sm" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, idx) => (
        <div
          key={idx}
          className="skeleton-bar"
          style={{
            height,
            width: idx === lines - 1 ? '68%' : '100%',
          }}
        />
      ))}
    </div>
  );
});
