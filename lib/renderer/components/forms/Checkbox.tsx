import type { InputHTMLAttributes, ReactNode } from 'react';

export interface CheckboxProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  variant?: 'row' | 'inline';
}

export function Checkbox({
  checked,
  onChange,
  label,
  variant = 'row',
  className = '',
  ...rest
}: CheckboxProps): ReactNode {
  const baseClass = variant === 'inline' ? 'checkbox-inline' : 'checkbox-row';
  return (
    <label className={`${baseClass}${className ? ` ${className}` : ''}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        {...rest}
      />
      <span>{label}</span>
    </label>
  );
}
