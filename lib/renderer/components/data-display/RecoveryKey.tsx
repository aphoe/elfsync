import type { ReactNode } from 'react';

export function RecoveryKey({
  value,
  testId,
}: {
  value: string;
  testId?: string;
}): ReactNode {
  return (
    <div className="recovery-key" data-testid={testId}>
      {value.split('-').map((group, index) => (
        <span key={`${group}-${index}`}>{group}</span>
      ))}
    </div>
  );
}
