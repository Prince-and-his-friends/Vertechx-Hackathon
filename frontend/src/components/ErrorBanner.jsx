import { memo } from 'react';
import { AlertOctagon, AlertTriangle, Info, X } from 'lucide-react';

function formatClockTime(unixSec) {
  if (!unixSec) return '';
  return new Date(unixSec * 1000).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function friendlyErrorText(error) {
  if (!error) return null;
  const code = error.code;
  const extra = error.extra || {};

  switch (code) {
    case 'RELEASE_NOT_BEFORE_T0':
      return `Quorum met. Release opens at T0 (${formatClockTime(extra.t0)}).`;
    case 'TAMPER_DETECTED': {
      const leaves = Array.isArray(extra.bad_leaves) ? extra.bad_leaves : [];
      const leafText = leaves
        .map((l) => `Center ${l.center} v${l.version}`)
        .join(', ');
      return leafText
        ? `Merkle framing alert: integrity mismatch detected on ${leafText}. Forensic attribution is blocked.`
        : error.message || 'Merkle integrity check failed. Forensic attribution is blocked.';
    }
    case 'BAD_SHARE':
      return 'The combined key did not match the published key; all pending shares were cleared.';
    case 'DUPLICATE':
      return 'This trustee already submitted a share for the current quorum.';
    case 'ARCHIVE_CLOSED':
      return 'The sealed archive is closed. Collect 3 of 5 archive shares from trustees to open forensics.';
    case 'WRONG_STATE':
      return `${error.message || 'Action not allowed in the current state.'}${
        extra.state ? ` (Current state: ${extra.state})` : ''
      }`;
    case 'NOT_AUTHENTICATED':
      return 'Authentication required or session expired. Please sign in again.';
    default:
      return error.message || String(error);
  }
}

/**
 * Displays typed ApiError or plain error messages with appropriate ASTRA alert styling.
 */
export const ErrorBanner = memo(function ErrorBanner({
  error,
  onDismiss,
  tone,
  className = '',
}) {
  if (!error) return null;

  const code = error.code;
  const isTamper = code === 'TAMPER_DETECTED';
  const resolvedTone =
    tone ||
    (isTamper || code === 'BAD_SHARE' || code === 'NOT_AUTHENTICATED'
      ? 'error'
      : code === 'RELEASE_NOT_BEFORE_T0' || code === 'DUPLICATE' || code === 'ARCHIVE_CLOSED'
        ? 'warn'
        : 'error');

  const Icon =
    resolvedTone === 'info'
      ? Info
      : resolvedTone === 'warn'
        ? AlertTriangle
        : AlertOctagon;

  return (
    <div
      role="alert"
      className={`banner banner-${resolvedTone} ${isTamper ? 'tamper-alert-shell' : ''} ${className}`.trim()}
    >
      <div className="row-wrap" style={{ alignItems: 'flex-start', gap: 10 }}>
        <Icon size={18} style={{ flexShrink: 0, marginTop: 1 }} />
        <div className="stack-sm" style={{ gap: 2 }}>
          {code && (
            <span className="font-mono" style={{ fontSize: 11, fontWeight: 700, opacity: 0.9 }}>
              {code}
            </span>
          )}
          <span>{friendlyErrorText(error)}</span>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          className="hash-icon-btn"
          onClick={onDismiss}
          aria-label="Dismiss message"
        >
          <X size={16} />
        </button>
      )}
    </div>
  );
});
