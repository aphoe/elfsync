import { LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

export function Spinner({
  size = 18,
  className = '',
}: {
  size?: number;
  className?: string;
}): ReactNode {
  return <LoaderCircle size={size} className={`spin ${className}`.trim()} aria-hidden="true" />;
}
