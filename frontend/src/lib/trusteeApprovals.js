import { useCallback, useEffect, useState } from 'react';

// Which one-time approvals this device has sent, per epoch and trustee. The server already
// refuses duplicates; this lets the page lock (and fade) the button right after the first press.
const KEY = 'sv_trustee_approvals';
const KINDS = ['release', 'switch', 'archive'];

function read() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function write(v) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // storage blocked: the lock still holds for this page view
  }
}

const keyOf = (epoch, trustee, kind) => `${epoch}:${trustee}:${kind}`;

export function useTrusteeApprovals(status) {
  const [map, setMap] = useState(read);
  const epoch = status?.epoch;
  const counts = KINDS.map((k) => status?.quorum?.[k] ?? 0).join(',');
  const v2Active = status?.active_version === 2;

  // Keep only the active epoch, and forget a kind once the server reports no approvals for it
  // (HQ cleared them), so the trustee can approve again.
  useEffect(() => {
    if (!epoch) return;
    const live = Object.fromEntries(KINDS.map((k, i) => [k, Number(counts.split(',')[i])]));
    setMap((prev) => {
      const next = {};
      for (const [k, at] of Object.entries(prev)) {
        const [e, , kind] = k.split(':');
        if (Number(e) !== Number(epoch)) continue;
        if (live[kind] === 0 && !(kind === 'switch' && v2Active)) continue;
        next[k] = at;
      }
      if (Object.keys(next).length === Object.keys(prev).length) return prev;
      write(next);
      return next;
    });
  }, [epoch, counts, v2Active]);

  const approved = useCallback((cardEpoch, trustee, kind) => Boolean(map[keyOf(cardEpoch, trustee, kind)]), [map]);
  const markApproved = useCallback((cardEpoch, trustee, kind) => {
    setMap((prev) => {
      const next = { ...prev, [keyOf(cardEpoch, trustee, kind)]: Date.now() };
      write(next);
      return next;
    });
  }, []);

  return { approved, markApproved };
}
