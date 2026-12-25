import type { ReactNode } from 'react';

export interface RadioCardOption<T extends string> {
  value: T;
  label: ReactNode;
  description?: ReactNode;
  tone?: 'default' | 'danger';
  testId?: string;
}

export interface RadioCardsProps<T extends string> {
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: Array<RadioCardOption<T>>;
  className?: string;
}

export function RadioCards<T extends string>({
  name,
  value,
  onChange,
  options,
  className = '',
}: RadioCardsProps<T>): ReactNode {
  return (
    <div className={`radio-cards${className ? ` ${className}` : ''}`}>
      {options.map((option) => {
        const active = value === option.value;
        const classes = [
          'radio-card',
          option.tone === 'danger' ? 'radio-card--danger' : '',
          active ? 'radio-card--active' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <label key={option.value} className={classes} data-testid={option.testId}>
            <input
              type="radio"
              name={name}
              checked={active}
              onChange={() => onChange(option.value)}
            />
            <div>
              <strong>{option.label}</strong>
              {option.description !== undefined && <span>{option.description}</span>}
            </div>
          </label>
        );
      })}
    </div>
  );
}
