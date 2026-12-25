import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: 'ghost';
}

export function IconButton({
  tone = 'ghost',
  className = '',
  type = 'button',
  children,
  ...rest
}: IconButtonProps): ReactNode {
  return (
    <button
      type={type}
      className={`icon-btn icon-btn--${tone}${className ? ` ${className}` : ''}`}
      {...rest}
    >
      {children}
    </button>
  );
}
