import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface LinkButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: 'default' | 'light';
}

export function LinkButton({
  tone = 'default',
  className = '',
  type = 'button',
  children,
  ...rest
}: LinkButtonProps): ReactNode {
  const classes = ['link-btn', tone === 'light' ? 'link-btn--light' : '', className]
    .filter(Boolean)
    .join(' ');
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
