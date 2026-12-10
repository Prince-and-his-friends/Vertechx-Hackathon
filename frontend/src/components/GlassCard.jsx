import { memo } from 'react';

/**
 * Translucent glass HUD card: corner brackets, cursor-tracking specular rim
 * (pointer vars are set by NavShell without re-rendering), optional mono eyebrow.
 */
export const GlassCard = memo(function GlassCard({
  eyebrow,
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
          <div style={{ minWidth: 0 }}>
            {eyebrow && (
              <div className="hud-eyebrow" style={{ marginBottom: 8 }}>
                {eyebrow}
              </div>
            )}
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
            {subtitle && (
              <p className="card-subtitle" style={Icon ? undefined : { paddingLeft: 0 }}>
                {subtitle}
              </p>
            )}
          </div>
          {actions && <div className="row-wrap">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
});
