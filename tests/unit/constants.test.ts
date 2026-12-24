import { describe, expect, it } from 'vitest';
import { SOURCE_URL } from '../../packages/engine/src/constants';

describe('app constants', () => {
  it('points the public source link at the GitHub repository', () => {
    expect(SOURCE_URL).toBe('https://github.com/aphoe/elfsync');
  });
});
