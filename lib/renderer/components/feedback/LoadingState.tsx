import type { ReactNode } from 'react';
import { Spinner } from './Spinner';

export function BigLoading({
  children,
  size = 26,
  className = '',
}: {
  children: ReactNode;
  size?: number;
  className?: string;
}): ReactNode {
  return (
    <div className={`big-loading${className ? ` ${className}` : ''}`}>
      <Spinner size={size} />
      {children}
    </div>
  );
}

export function InlineLoading({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="inline-loading">
      <Spinner size={16} />
      {children}
    </div>
  );
}

export function InlineMessage({ children }: { children: ReactNode }): ReactNode {
  return <div className="empty-inline">{children}</div>;
}

export function InlineSpinner({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="empty-inline">
      <Spinner size={16} />
      {children}
    </div>
  );
}
