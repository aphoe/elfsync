import type { ReactNode } from 'react';

export interface SectionHeadingProps {
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
}

export function SectionHeading({
  title,
  description,
  aside,
}: SectionHeadingProps): ReactNode {
  return (
    <div className="section-heading">
      <div>
        <h2>{title}</h2>
        {description !== undefined && description !== null && <p>{description}</p>}
      </div>
      {aside}
    </div>
  );
}
