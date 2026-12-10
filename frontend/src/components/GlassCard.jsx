import { memo } from 'react';

/**
 * Translucent cosmic glass card with optional interactive hover lift and tone.
 */
export const GlassCard = memo(function GlassCard({
  title,
  subtitle,
  icon: Icon,
  actions,
  tone = 'default',
  interactive = false,
  className = '',
  children,
}) {
  const toneClass =
    tone === 'danger'
      ? 'glass-card-danger'
      : tone === 'success'
        ? 'glass-card-success'
        : '';

  return (
    <section
      className={`glass-card ${interactive ? 'glass-card-interactive' : ''} ${toneClass} ${className}`.trim()}
    >
      {(title || actions) && (
        <header className="card-header">
          <div>
            {title && (
              <h2 className="card-title">
                {Icon && <Icon size={17} style={{ color: 'var(--cyan)', flexShrink: 0 }} />}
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
