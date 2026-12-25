import type { InputHTMLAttributes, ReactNode } from 'react';

export interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  valid?: boolean;
}

export function TextInput({
  invalid = false,
  valid = false,
  className = '',
  ...rest
}: TextInputProps): ReactNode {
  const stateClass = invalid ? 'input--invalid' : valid ? 'input--valid' : '';
  const classes = [stateClass, className].filter(Boolean).join(' ');
  return <input className={classes || undefined} {...rest} />;
}
