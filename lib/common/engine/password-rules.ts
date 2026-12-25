export const PASSWORD_MIN_LENGTH = 12;

export type PasswordRuleId = 'length' | 'capital' | 'number' | 'symbol';

export interface PasswordRule {
  id: PasswordRuleId;
  label: string;
  met: boolean;
}

export function evaluatePasswordRules(password: string): PasswordRule[] {
  const value = typeof password === 'string' ? password : '';
  return [
    {
      id: 'length',
      label: `At least ${PASSWORD_MIN_LENGTH} characters`,
      met: value.length >= PASSWORD_MIN_LENGTH,
    },
    {
      id: 'capital',
      label: 'At least one capital letter (A–Z)',
      met: /[A-Z]/.test(value),
    },
    {
      id: 'number',
      label: 'At least one number (0–9)',
      met: /[0-9]/.test(value),
    },
    {
      id: 'symbol',
      label: 'At least one symbol (!@#$% etc.)',
      met: /[^A-Za-z0-9\s]/.test(value),
    },
  ];
}

export function isPasswordStrong(password: string): boolean {
  return evaluatePasswordRules(password).every((rule) => rule.met);
}

export function passwordRuleSummary(): string {
  return `Password must be at least ${PASSWORD_MIN_LENGTH} characters and include a capital letter, a number and a symbol`;
}
