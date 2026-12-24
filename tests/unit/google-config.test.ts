import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  attachGoogleClientId,
  googleClientJsonCandidates,
  resolveGoogleClientConfig,
} from '../../apps/desktop/src/main/google-config';

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix));
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, JSON.stringify(value), 'utf8');
}

describe('Google OAuth client configuration', () => {
  it('orders explicit overrides before bundled and legacy locations and removes duplicates', () => {
    const base = path.resolve('C:/ElfSyncTest');
    const userData = path.join(base, 'user-data');
    const bundled = path.join(base, 'dist-electron');
    const resources = path.join(base, 'resources');
    const cwd = path.join(base, 'cwd');
    const exec = path.join(base, 'app');
    const envPath = path.join(base, 'override', 'client.json');
    const candidates = googleClientJsonCandidates({
      envPath,
      userDataDir: userData,
      bundledDir: bundled,
      resourcesDir: resources,
      cwd,
      execDir: exec,
    });
    expect(candidates).toEqual([
      path.resolve(envPath),
      path.resolve(userData, 'google-client.json'),
      path.resolve(bundled, 'google-client.json'),
      path.resolve(resources, 'google-client.json'),
      path.resolve(cwd, 'google-client.json'),
      path.resolve(exec, 'google-client.json'),
    ]);

    const deduped = googleClientJsonCandidates({
      userDataDir: bundled,
      bundledDir: bundled,
    });
    expect(deduped).toEqual([path.resolve(bundled, 'google-client.json')]);
  });

  it('prefers a user override, falls back past malformed files to the bundled client', async () => {
    const root = await tempDir('elfsync-google-config-');
    try {
      const userDataDir = path.join(root, 'user-data');
      const bundledDir = path.join(root, 'dist-electron');
      await mkdir(userDataDir, { recursive: true });
      await mkdir(bundledDir, { recursive: true });
      await writeJson(path.join(userDataDir, 'google-client.json'), {
        installed: { client_id: 'user-id.apps.googleusercontent.com' },
      });
      await writeJson(path.join(bundledDir, 'google-client.json'), {
        installed: { client_id: 'bundled-id.apps.googleusercontent.com' },
      });

      const override = await resolveGoogleClientConfig({ userDataDir, bundledDir });
      expect(override?.clientId).toBe('user-id.apps.googleusercontent.com');

      await writeFile(path.join(userDataDir, 'google-client.json'), '{broken json', 'utf8');
      const fallback = await resolveGoogleClientConfig({ userDataDir, bundledDir });
      expect(fallback?.clientId).toBe('bundled-id.apps.googleusercontent.com');

      await rm(path.join(bundledDir, 'google-client.json'), { force: true });
      expect(await resolveGoogleClientConfig({ userDataDir, bundledDir })).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
    }
  });

  it('uses an explicit file path first and falls back to ELS_GOOGLE_CLIENT_ID', async () => {
    const root = await tempDir('elfsync-google-env-');
    try {
      const envFile = path.join(root, 'override.json');
      const userDataDir = path.join(root, 'user-data');
      const bundledDir = path.join(root, 'dist-electron');
      await writeJson(envFile, { clientId: 'env-file-id.apps.googleusercontent.com' });
      await mkdir(userDataDir, { recursive: true });
      await writeJson(path.join(userDataDir, 'google-client.json'), { clientId: 'user-data-id' });

      const fromFile = await resolveGoogleClientConfig({ envPath: envFile, userDataDir, bundledDir });
      expect(fromFile?.clientId).toBe('env-file-id.apps.googleusercontent.com');

      const fromEnv = await resolveGoogleClientConfig({
        userDataDir: path.join(root, 'missing'),
        bundledDir: path.join(root, 'missing-bundled'),
        envClientId: 'env-id.apps.googleusercontent.com',
      });
      expect(fromEnv?.clientId).toBe('env-id.apps.googleusercontent.com');

      const none = await resolveGoogleClientConfig({
        userDataDir: path.join(root, 'missing'),
        bundledDir: path.join(root, 'missing-bundled'),
      });
      expect(none).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
    }
  });

  it('records the bundled client ID on new vaults without overriding an explicit one', () => {
    expect(
      attachGoogleClientId('setupNewVault', { password: 'secret' }, 'bundled-id.apps.googleusercontent.com'),
    ).toEqual({ password: 'secret', clientId: 'bundled-id.apps.googleusercontent.com' });
    expect(
      attachGoogleClientId(
        'setupNewVault',
        { password: 'secret', clientId: 'explicit-id' },
        'bundled-id.apps.googleusercontent.com',
      ),
    ).toEqual({ password: 'secret', clientId: 'explicit-id' });
    expect(attachGoogleClientId('getSnapshot', {}, 'bundled-id.apps.googleusercontent.com')).toEqual({});
    expect(attachGoogleClientId('setupNewVault', { password: 'secret' }, undefined)).toEqual({
      password: 'secret',
    });
  });
});

describe('bundled Google client build helper', () => {
  it('copies a root google-client.json into the build output and removes stale output when absent', async () => {
    const root = await tempDir('elfsync-embed-google-');
    try {
      const buildDir = path.join(root, 'dist-electron');
      const helperUrl = new URL('../../scripts/embed-google-client.mjs', import.meta.url).href;
      const helper = (await import(helperUrl)) as {
        embedGoogleClientConfig: (rootDir: string, outDir: string) => Promise<boolean>;
      };
      const clientJson = '{"installed":{"client_id":"build-id.apps.googleusercontent.com"}}\n';
      await writeFile(path.join(root, 'google-client.json'), clientJson, 'utf8');

      expect(await helper.embedGoogleClientConfig(root, buildDir)).toBe(true);
      expect(await readFile(path.join(buildDir, 'google-client.json'), 'utf8')).toBe(clientJson);

      await rm(path.join(root, 'google-client.json'), { force: true });
      expect(await helper.embedGoogleClientConfig(root, buildDir)).toBe(false);
      await expect(readFile(path.join(buildDir, 'google-client.json'), 'utf8')).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
    }
  });
});
