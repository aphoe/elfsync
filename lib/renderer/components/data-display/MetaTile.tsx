import type { ReactNode } from 'react';

export function MetaTile({
  label,
  value,
  title,
}: {
  label: ReactNode;
  value: ReactNode;
  title?: string;
}): ReactNode {
  return (
    <div className="meta-tile">
      <span>{label}</span>
      <strong title={title}>{value}</strong>
    </div>
  );
}
