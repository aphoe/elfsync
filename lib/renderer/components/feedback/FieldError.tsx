import type { ReactNode } from 'react';

export function FieldError({
  children,
  testId,
}: {
  children?: ReactNode;
  testId?: string;
}): ReactNode {
  if (!children) return null;
  return (
    <div className="field-error" data-testid={testId}>
      {children}
    </div>
  );
}
