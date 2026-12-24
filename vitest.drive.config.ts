import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/drive/**/*.test.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 180_000,
    pool: 'forks',
    reporters: ['default'],
  },
});
