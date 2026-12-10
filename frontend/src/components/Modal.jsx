import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

/**
 * Accessible confirmation / detail modal with Escape-to-close and initial focus management.
 */
export function Modal({ open, title, onClose, children, footer }) {
  const closeBtnRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    closeBtnRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="modal-panel stack-md">
        <div className="row-between">
          <h3 id="modal-title" style={{ fontSize: 17 }}>
            {title}
          </h3>
          <button
            ref={closeBtnRef}
            type="button"
            className="hash-icon-btn"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>
        <div>{children}</div>
        {footer && <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>{footer}</div>}
      </div>
    </div>
  );
}
