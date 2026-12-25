import type { ReactNode } from 'react';

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Field({ label, hint, children, className = '' }: FieldProps): ReactNode {
  return (
    <label className={`field${className ? ` ${className}` : ''}`}>
      <span className="field__label">{label}</span>
      {children}
      {hint !== undefined && hint !== null && <span className="field__hint">{hint}</span>}
    </label>
  );
}
