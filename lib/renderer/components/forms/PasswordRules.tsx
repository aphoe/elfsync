import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

export interface PasswordRuleItem {
  id: string;
  label: string;
  met: boolean;
}

export function PasswordRules({ rules }: { rules: PasswordRuleItem[] }): ReactNode {
  return (
    <ul className="password-rules" data-testid="password-rules">
      {rules.map((rule) => (
        <li
          key={rule.id}
          className={`password-rule${rule.met ? ' password-rule--met' : ''}`}
          data-testid={`password-rule-${rule.id}`}
          data-met={rule.met ? 'true' : 'false'}
        >
          <span className="password-rule__icon">
            <Check size={11} />
          </span>
          {rule.label}
        </li>
      ))}
    </ul>
  );
}
