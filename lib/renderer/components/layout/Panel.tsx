import type { CSSProperties, ReactNode } from 'react';

export type PanelTone = 'default' | 'danger' | 'danger-soft';

export interface PanelHeadingProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  aside?: ReactNode;
  style?: CSSProperties;
}

export function PanelHeading({
  title,
  description,
  icon,
  aside,
  style,
}: PanelHeadingProps): ReactNode {
  return (
    <div className="panel__heading" style={style}>
      <div>
        <h3>
          {icon}
          {title}
        </h3>
        {description !== undefined && description !== null && <p>{description}</p>}
      </div>
      {aside}
    </div>
  );
}

export interface PanelProps extends PanelHeadingProps {
  tone?: PanelTone;
  className?: string;
  testId?: string;
  children: ReactNode;
}

export function Panel({
  title,
  description,
  icon,
  aside,
  style,
  tone = 'default',
  className = '',
  testId,
  children,
}: PanelProps): ReactNode {
  const classes = [
    'panel',
    tone === 'danger' ? 'panel--danger' : '',
    tone === 'danger-soft' ? 'panel--danger-soft' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <section className={classes} data-testid={testId}>
      <PanelHeading title={title} description={description} icon={icon} aside={aside} style={style} />
      {children}
    </section>
  );
}
