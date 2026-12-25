import type { ReactNode } from 'react';

export type PillTone = 'neutral' | 'mint' | 'warn' | 'danger';

export function Pill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: PillTone;
}): ReactNode {
  return <span className={`pill pill--${tone}`}>{children}</span>;
}
