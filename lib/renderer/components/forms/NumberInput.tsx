import type { InputHTMLAttributes, ReactNode } from 'react';

export interface NumberInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> {
  value: number;
  onValueChange: (value: string) => void;
  unit: string;
}

export function NumberInput({ value, onValueChange, unit, ...rest }: NumberInputProps): ReactNode {
  return (
    <div className="number-input">
      <input
        type="number"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        {...rest}
      />
      <span>{unit}</span>
    </div>
  );
}
