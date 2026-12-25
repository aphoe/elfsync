import type { ReactNode } from 'react';

export type CalloutTone = 'mint' | 'warn' | 'danger' | 'conflict';

export interface CalloutProps {
  tone?: CalloutTone;
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
  className?: string;
  'data-testid'?: string;
}

export function Callout({
  tone = 'mint',
  icon,
  title,
  children,
  onClick,
  className = '',
  ...rest
}: CalloutProps): ReactNode {
  const classes = `callout callout--${tone}${className ? ` ${className}` : ''}`;
  const content = (
    <>
      {icon}
      <div>
        {title !== undefined && title !== null && <strong>{title}</strong>}
        {children !== undefined && children !== null && <span>{children}</span>}
      </div>
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={classes} onClick={onClick} {...rest}>
        {content}
      </button>
    );
  }
  return (
    <div className={classes} {...rest}>
      {content}
    </div>
  );
}
