import { describe, expect, it } from 'vitest';
import {
  evaluatePasswordRules,
  isPasswordStrong,
  passwordRuleSummary,
} from '../../packages/engine/src/password-rules';

function metRules(password: string): Record<string, boolean> {
  return Object.fromEntries(evaluatePasswordRules(password).map((rule) => [rule.id, rule.met]));
}

describe('password rules', () => {
  it('requires 12 characters, a capital letter, a number and a symbol', () => {
    expect(metRules('short1!A')).toEqual({
      length: false,
      capital: true,
      number: true,
      symbol: true,
    });
    expect(metRules('all lowercase 123!')).toEqual({
      length: true,
      capital: false,
      number: true,
      symbol: true,
    });
    expect(metRules('No numbers here!')).toEqual({
      length: true,
      capital: true,
      number: false,
      symbol: true,
    });
    expect(metRules('No symbol here 123')).toEqual({
      length: true,
      capital: true,
      number: true,
      symbol: false,
    });
    expect(metRules('Correct horse 42!')).toEqual({
      length: true,
      capital: true,
      number: true,
      symbol: true,
    });
  });

  it('treats spaces as separators, not symbols', () => {
    expect(metRules('Correct Horse 42')).toMatchObject({ symbol: false });
    expect(isPasswordStrong('Correct horse 42!')).toBe(true);
    expect(isPasswordStrong('correct horse 42!')).toBe(false);
    expect(isPasswordStrong('Correct horse 42')).toBe(false);
    expect(isPasswordStrong('Correct horse!!')).toBe(false);
  });

  it('returns stable rule ids and a readable summary for errors', () => {
    const rules = evaluatePasswordRules('');
    expect(rules.map((rule) => rule.id)).toEqual(['length', 'capital', 'number', 'symbol']);
    expect(rules.every((rule) => rule.met === false)).toBe(true);
    expect(passwordRuleSummary()).toMatch(/12 characters/i);
    expect(passwordRuleSummary()).toMatch(/capital/i);
    expect(passwordRuleSummary()).toMatch(/number/i);
    expect(passwordRuleSummary()).toMatch(/symbol/i);
  });
});
