import type { ReactNode } from 'react';

export type StatCardTone = 'teal' | 'mint' | 'blue' | 'amber';

export interface StatCardProps {
  icon: ReactNode;
  tone: StatCardTone;
  label: string;
  value: ReactNode;
  hint: ReactNode;
  smallValue?: boolean;
  attention?: boolean;
}

export function StatCard({
  icon,
  tone,
  label,
  value,
  hint,
  smallValue = false,
  attention = false,
}: StatCardProps): ReactNode {
  return (
    <div className={`stat-card${attention ? ' stat-card--attention' : ''}`}>
      <span className={`stat-card__icon stat-card__icon--${tone}`}>{icon}</span>
      <div>
        <span className="stat-card__label">{label}</span>
        <strong className={smallValue ? 'stat-card__strong--sm' : undefined}>{value}</strong>
        <small>{hint}</small>
      </div>
    </div>
  );
}
