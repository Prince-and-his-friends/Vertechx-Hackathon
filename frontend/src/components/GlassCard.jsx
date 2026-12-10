import { memo } from 'react';

/**
 * Content card: solid surface, title, optional one-line description and header actions.
 * (Name kept for compatibility with existing pages.)
 */
export const GlassCard = memo(function GlassCard({
  title,
  subtitle,
  icon: Icon,
  actions,
  tone = 'default',
  className = '',
  children,
}) {
  const toneClass =
    tone === 'danger' ? 'glass-card-danger' : tone === 'success' ? 'glass-card-success' : '';

  return (
    <section className={`glass-card ${toneClass} ${className}`.trim()}>
      {(title || actions) && (
        <header className="card-header">
          <div style={{ minWidth: 0 }}>
            {title && (
              <h2 className="card-title">
                {Icon && (
                  <span className="card-title-icon" aria-hidden="true">
                    <Icon size={16} />
                  </span>
                )}
                <span>{title}</span>
              </h2>
            )}
            {subtitle && <p className="card-subtitle">{subtitle}</p>}
          </div>
          {actions && <div className="row-wrap">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
});
