import type { ReactNode } from 'react';

export type SummaryStatTone = 'ok' | 'skip' | 'fail';

export function SummaryStat({
  tone,
  icon,
  value,
  label,
}: {
  tone: SummaryStatTone;
  icon: ReactNode;
  value: ReactNode;
  label: string;
}): ReactNode {
  return (
    <div className={`summary-stat summary-stat--${tone}`}>
      {icon}
      <div>
        <strong>{value}</strong>
        <span>{label}</span>
      </div>
    </div>
  );
}
