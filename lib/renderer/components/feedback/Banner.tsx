import type { ReactNode } from 'react';

export interface BannerProps {
  tone?: 'danger' | 'warn';
  icon?: ReactNode;
  title: ReactNode;
  description: ReactNode;
  action?: ReactNode;
  testId?: string;
}

export function Banner({
  tone = 'danger',
  icon,
  title,
  description,
  action,
  testId,
}: BannerProps): ReactNode {
  return (
    <div className={`banner banner--${tone}`} data-testid={testId}>
      {icon}
      <div>
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      {action}
    </div>
  );
}
