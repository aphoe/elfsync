import { describe, expect, it } from 'vitest';
import { resolveAppIdentity } from '../../lib/common/app-identity';

describe('Windows app identity', () => {
  it('uses the app title ElfSync instead of the com.elfsync.app package id', () => {
    const production = resolveAppIdentity(false);
    expect(production).toEqual({ displayName: 'ElfSync', appUserModelId: 'ElfSync' });
    expect(production.appUserModelId).not.toBe('com.elfsync.app');

    const test = resolveAppIdentity(true);
    expect(test.displayName).toBe('ElfSync');
    expect(test.appUserModelId).toBe('ElfSync.test');
    expect(test.appUserModelId).not.toBe('com.elfsync.app');
  });
});
