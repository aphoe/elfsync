#!/usr/bin/env node
/**
 * Full local verification for ElfSync.
 * Runs type checks, lint, all tests against the fake Drive, the real Electron
 * E2E suite, the Windows installer build, and a packaged-app smoke launch.
 * Any non-zero exit stops the run and makes `npm run verify` exit non-zero.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const startedAt = Date.now();
const results = [];

function run(label, command, args) {
  process.stdout.write(`\n[verify] ${label}\n`);
  const stageStart = Date.now();
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
    shell: isWindows,
  });
  const seconds = ((Date.now() - stageStart) / 1000).toFixed(1);
  if (result.error) {
    process.stderr.write(`\n[verify] FAILED ${label}: ${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.stderr.write(`\n[verify] FAILED ${label} (exit ${result.status ?? 'signal'}) after ${seconds}s\n`);
    process.exit(result.status ?? 1);
  }
  results.push({ label, seconds });
  process.stdout.write(`[verify] PASSED ${label} (${seconds}s)\n`);
}

run('1/7 TypeScript type checks', 'npm', ['run', 'typecheck']);
run('2/7 ESLint', 'npm', ['run', 'lint']);
run('3/7 Unit and integration tests against the fake Drive', 'npm', ['run', 'test:unit']);
run('4/7 Build main, preload, engine host, renderer and decryption CLI', 'npm', ['run', 'build']);
run('5/7 Electron E2E with Playwright (setup, backup, restore, conflict, settings)', 'npm', [
  'run',
  'test:e2e',
]);
run('6/7 Windows NSIS installer build (unsigned)', 'npm', ['run', 'dist:win']);
run('7/7 Packaged application smoke launch', process.execPath, ['scripts/smoke-packaged.mjs']);

const total = ((Date.now() - startedAt) / 1000).toFixed(1);
process.stdout.write('\n[verify] ALL CHECKS PASSED\n');
for (const item of results) {
  process.stdout.write(`  ✓ ${item.label} (${item.seconds}s)\n`);
}
process.stdout.write(`[verify] Total ${total}s\n`);
process.exit(0);
