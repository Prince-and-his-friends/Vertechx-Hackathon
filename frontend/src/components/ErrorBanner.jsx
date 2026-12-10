import { memo } from 'react';
import { AlertOctagon, AlertTriangle, Info, X } from 'lucide-react';
import { humanize } from '../lib/labels.js';

function formatClockTime(unixSec) {
  if (!unixSec) return '';
  return new Date(unixSec * 1000).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

const TITLES = {
  TAMPER_DETECTED: 'Tamper detected',
  BAD_SHARE: 'Approval rejected',
  DUPLICATE: 'Already approved',
  ARCHIVE_CLOSED: 'Archive sealed',
  WRONG_STATE: 'Not available at this stage',
  NOT_AUTHENTICATED: 'Signed out',
  RATE_LIMITED: 'Too many attempts',
  OLD_CARD: 'Old card',
  BAD_CARD: 'Card not recognised',
  SCAN_ERROR: 'Camera unavailable',
};

function friendlyErrorText(error) {
  if (!error) return null;
  const extra = error.extra || {};

  switch (error.code) {
    case 'RELEASE_NOT_BEFORE_T0':
      return `Quorum met. Release opens at ${formatClockTime(extra.t0) || 'the release time'}.`;
    case 'TAMPER_DETECTED': {
      const leaves = Array.isArray(extra.bad_leaves) ? extra.bad_leaves : [];
      const leafText = leaves.map((l) => `Center ${l.center} v${l.version}`).join(', ');
      return leafText
        ? `Integrity check failed for ${leafText}. Leak tracing is blocked.`
        : error.message || 'Integrity check failed. Leak tracing is blocked.';
    }
    case 'BAD_SHARE':
      return 'The combined key did not match the published key; all pending shares were cleared.';
    case 'DUPLICATE':
      return 'This trustee already submitted a share for the current quorum.';
    case 'ARCHIVE_CLOSED':
      return 'The archive opens after 3 of 5 archive shares from trustees.';
    case 'WRONG_STATE':
      return `${error.message || 'This action is not available right now.'}${
        extra.state ? ` Current stage: ${humanize(extra.state)}.` : ''
      }`;
    case 'NOT_AUTHENTICATED':
      return 'Your session ended. Sign in again.';
    default:
      return error.message || String(error);
  }
}

/** Typed API errors and plain error messages, in plain language. */
export const ErrorBanner = memo(function ErrorBanner({ error, onDismiss, tone, className = '' }) {
  if (!error) return null;

  const code = error.code;
  const isTamper = code === 'TAMPER_DETECTED';
  const resolvedTone =
    tone ||
    (code === 'RELEASE_NOT_BEFORE_T0' || code === 'DUPLICATE' || code === 'ARCHIVE_CLOSED' ? 'warn' : 'error');
  const Icon = resolvedTone === 'info' ? Info : resolvedTone === 'warn' ? AlertTriangle : AlertOctagon;
  const title = TITLES[code];

  return (
    <div
      role="alert"
      data-code={code || undefined}
      className={`banner banner-${resolvedTone} banner-row ${isTamper ? 'tamper-alert-shell' : ''} ${className}`.trim()}
    >
      <Icon size={18} className="banner-icon" aria-hidden="true" />
      <div className="banner-body">
        {title && <strong className="banner-title">{title}</strong>}
        <span>{friendlyErrorText(error)}</span>
      </div>
      {onDismiss && (
        <button type="button" className="hash-icon-btn" onClick={onDismiss} aria-label="Dismiss message">
          <X size={16} />
        </button>
      )}
    </div>
  );
});
