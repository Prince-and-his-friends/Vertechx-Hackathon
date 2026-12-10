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

/** Live countdown to the release time, anchored to server time so local clock drift cannot skew it. */
export const Countdown = memo(function Countdown({ t0, serverTime, label = 'Release' }) {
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

  const base =
    serverTime && syncedAtServer === serverTime ? syncedAtServer + elapsedSinceSync : serverTime || syncedAtServer;

  if (!t0 || !base) {
    return (
      <span className="badge">
        <Clock size={12} aria-hidden="true" /> {label} time not set
      </span>
    );
  }

  const remaining = t0 - base;
  const open = remaining <= 0;

  return (
    <span className={`badge tabular ${open ? 'badge-green' : 'badge-amber'}`} role="timer">
      <Clock size={12} aria-hidden="true" />
      {open ? `${label} time reached` : `${label} in ${formatDuration(remaining)}`}
    </span>
  );
});
