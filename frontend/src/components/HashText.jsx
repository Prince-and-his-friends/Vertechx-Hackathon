import { memo, useState } from 'react';
import { Check, Copy, Maximize2, Minimize2 } from 'lucide-react';

/**
 * Displays long hex/base64url hashes and fingerprints concisely (e.g. a1b2…9f0e)
 * with instant copy and expand controls.
 */
export const HashText = memo(function HashText({
  value,
  head = 8,
  tail = 6,
  label,
  allowExpand = true,
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!value) {
    return <span className="font-mono" style={{ color: 'var(--text-muted)' }}>—</span>;
  }

  const text = String(value);
  const isShort = text.length <= head + tail + 3;
  const shown = expanded || isShort ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  return (
    <span className="hash-pill" title={text}>
      {label && (
        <span style={{ color: 'var(--text-muted)', fontSize: 11, fontFamily: 'var(--font-sans)' }}>
          {label}
        </span>
      )}
      <span className="hash-value">{shown}</span>
      <button
        type="button"
        className="hash-icon-btn"
        onClick={handleCopy}
        aria-label={`Copy ${label || 'hash'}`}
      >
        {copied ? <Check size={13} style={{ color: 'var(--green)' }} /> : <Copy size={13} />}
      </button>
      {allowExpand && !isShort && (
        <button
          type="button"
          className="hash-icon-btn"
          onClick={() => setExpanded((prev) => !prev)}
          aria-label={expanded ? 'Collapse hash' : 'Expand full hash'}
        >
          {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      )}
    </span>
  );
});
