import type { ReactNode } from 'react';

export interface EmptyStateProps {
  art?: ReactNode;
  artClassName?: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  testId?: string;
}

export function EmptyState({
  art,
  artClassName = '',
  title,
  description,
  actions,
  className = '',
  testId,
}: EmptyStateProps): ReactNode {
  return (
    <div className={`empty-state${className ? ` ${className}` : ''}`} data-testid={testId}>
      {art !== undefined && art !== null && (
        <span className={`empty-state__art${artClassName ? ` ${artClassName}` : ''}`}>{art}</span>
      )}
      <h3>{title}</h3>
      {description !== undefined && description !== null && <p>{description}</p>}
      {actions && <div className="empty-state__actions">{actions}</div>}
    </div>
  );
}
