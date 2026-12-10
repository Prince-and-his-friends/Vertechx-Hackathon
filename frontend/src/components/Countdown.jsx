import { memo, useEffect, useState } from 'react';
import { Clock } from 'lucide-react';

function formatDuration(totalSec) {
  if (totalSec <= 0) return '00:00';
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = Math.floor(totalSec % 60);
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

/**
 * Live countdown anchored to server_time so local clock drift does not skew T0.
 */
export const Countdown = memo(function Countdown({
  t0,
  serverTime,
  label = 'T0 Gate',
}) {
  const [elapsedSinceSync, setElapsedSinceSync] = useState(0);
  const [syncedAtServer, setSyncedAtServer] = useState(() => serverTime || 0);

  useEffect(() => {
    const baseClient = Date.now();
    const id = setInterval(() => {
      setSyncedAtServer(serverTime || Math.floor(Date.now() / 1000));
      setElapsedSinceSync(Math.floor((Date.now() - baseClient) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [serverTime]);

  if (!t0) {
    return (
      <span className="badge font-mono">
        <Clock size={12} /> {label}: —
      </span>
    );
  }

  const base = serverTime && syncedAtServer === serverTime
    ? syncedAtServer + elapsedSinceSync
    : serverTime || syncedAtServer;

  if (!base) {
    return (
      <span className="badge font-mono">
        <Clock size={12} /> {label}: —
      </span>
    );
  }

  const remaining = t0 - base;
  const open = remaining <= 0;

  return (
    <span className={`badge ${open ? 'badge-green' : 'badge-amber'} font-mono`}>
      <Clock size={12} />
      <span>
        {label}: {open ? 'T0 REACHED' : `T-${formatDuration(remaining)}`}
      </span>
    </span>
  );
});
