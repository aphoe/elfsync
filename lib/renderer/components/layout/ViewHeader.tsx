import type { ReactNode } from 'react';

export interface ViewHeaderProps {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  compact?: boolean;
}

export function ViewHeader({
  eyebrow,
  title,
  description,
  aside,
  compact = false,
}: ViewHeaderProps): ReactNode {
  return (
    <header className={`view-header${compact ? ' view-header--compact' : ''}`}>
      <div>
        {eyebrow !== undefined && eyebrow !== null && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {description !== undefined && description !== null && <p>{description}</p>}
      </div>
      {aside !== undefined && aside !== null && <div className="view-header__right">{aside}</div>}
    </header>
  );
}
