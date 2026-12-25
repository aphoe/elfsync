import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Spinner } from '../feedback/Spinner';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger'
  | 'danger-ghost'
  | 'sidebar-primary'
  | 'sidebar-ghost';

export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  full?: boolean;
  loading?: boolean;
  loadingText?: ReactNode;
  icon?: ReactNode;
  iconAfter?: ReactNode;
  spinnerSize?: number;
}

export function Button({
  variant = 'primary',
  size = 'md',
  full = false,
  loading = false,
  loadingText,
  icon,
  iconAfter,
  spinnerSize = 16,
  className = '',
  children,
  type = 'button',
  disabled,
  ...rest
}: ButtonProps): ReactNode {
  const classes = [
    'btn',
    `btn--${variant}`,
    size === 'sm' ? 'btn--sm' : '',
    size === 'lg' ? 'btn--lg' : '',
    full ? 'btn--full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button type={type} className={classes} disabled={disabled || loading} {...rest}>
      {loading ? <Spinner size={spinnerSize} /> : icon}
      {loading && loadingText !== undefined ? loadingText : children}
      {iconAfter}
    </button>
  );
}
