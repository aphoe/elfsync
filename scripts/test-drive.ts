#!/usr/bin/env node
/**
 * Real Google Drive test entry point. Uses google-client.json in the project
 * root, opens the system browser once for sign-in, and removes only the test
 * folders it creates. If credentials are missing, print exact owner steps and
 * exit with code 2 (not run) so this is never mistaken for a passing test.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadGoogleClientConfig } from '../packages/engine/src/storage/google-oauth';

async function main(): Promise<number> {
  const configPath = path.resolve('google-client.json');
  if (!existsSync(configPath)) {
    process.stderr.write(
      [
        'Needs owner: real Google Drive tests were not run.',
        '',
        'Exact steps:',
        '1. In Google Cloud Console create (or choose) a project and enable the Google Drive API.',
        '2. Configure the OAuth consent screen. Add only the scope https://www.googleapis.com/auth/drive.file.',
        '   While the project is in Testing, refresh tokens expire after 7 days; publish it as In production before real use.',
        '3. Create an OAuth client of type "Desktop app" and download its JSON.',
        '4. Save it as google-client.json in the project root (it is gitignored; never commit it).',
        '5. Run: npm run test:drive',
        '6. Approve the sign-in in the browser that opens. The test creates folders named "ElfSync Test <id>" and removes only those folders afterwards.',
        '7. Record the result and evidence in PROGRESS.md.',
        '',
      ].join('\n'),
    );
    return 2;
  }
  try {
    await loadGoogleClientConfig(configPath);
  } catch (error) {
    process.stderr.write(`Invalid google-client.json: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const vitest = path.resolve('node_modules/vitest/vitest.mjs');
  const result = spawnSync(
    process.execPath,
    [vitest, 'run', '--config', 'vitest.drive.config.ts'],
    {
      stdio: 'inherit',
      env: { ...process.env, ELS_DRIVE_TEST: '1' },
    },
  );
  return result.status ?? 1;
}

void main().then((code) => {
  process.exitCode = code;
});
