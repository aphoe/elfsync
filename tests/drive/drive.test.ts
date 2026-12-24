import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ElfSyncEngine } from '../../packages/engine/src/engine';
import { hashContent } from '../../packages/engine/src/crypto';
import type { GoogleTokenSet, GoogleTokenStore } from '../../packages/engine/src/storage/google-oauth';
import {
  GoogleOAuth,
  loadGoogleClientConfig,
  type GoogleClientConfig,
} from '../../packages/engine/src/storage/google-oauth';
import { GoogleDriveAdapter } from '../../packages/engine/src/storage/google-drive';
import { runStorageContract } from '../contracts/storage-contract';

const ENABLED = process.env.ELS_DRIVE_TEST === '1';

function openInSystemBrowser(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let child;
    if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '""', url], { windowsHide: true, stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [url], { stdio: 'ignore' });
    }
    child.once('error', reject);
    child.once('spawn', () => resolve());
  });
}

class MemoryTokenStore implements GoogleTokenStore {
  tokens: GoogleTokenSet | null = null;
  async load(): Promise<GoogleTokenSet | null> {
    return this.tokens;
  }
  async save(tokens: GoogleTokenSet): Promise<void> {
    this.tokens = tokens;
  }
  async clear(): Promise<void> {
    this.tokens = null;
  }
}

const describeDrive = ENABLED ? describe : describe.skip;
const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

describeDrive('real Google Drive', () => {
  let client: GoogleClientConfig;
  let oauth: GoogleOAuth;
  const tokenStore = new MemoryTokenStore();

  beforeAll(async () => {
    const configPath = path.resolve('google-client.json');
    client = await loadGoogleClientConfig(configPath);
    oauth = new GoogleOAuth({
      client,
      tokenStore,
      openExternal: openInSystemBrowser,
      signInTimeoutMs: 5 * 60 * 1000,
    });
    await oauth.signIn();
  });

  afterAll(async () => {
    await oauth?.signOut().catch(() => undefined);
  });

  runStorageContract('Google Drive (drive.file)', async () => {
    const adapter = new GoogleDriveAdapter({
      tokenProvider: oauth,
      rootName: `ElfSync Test ${runId}`,
      clientId: client.clientId,
    });
    return {
      adapter,
      cleanup: async () => {
        await adapter.deleteRootForTest().catch(() => undefined);
      },
    };
  });

  it('uploads and restores one encrypted file through the real Drive adapter', async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'elfsync-drive-real-'));
    const workspace = path.join(temp, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'drive-real.txt');
    const secret = `real Google Drive upload ${runId}`;
    await writeFile(source, secret);
    const adapter = new GoogleDriveAdapter({
      tokenProvider: oauth,
      rootName: `ElfSync Engine Test ${runId}`,
      clientId: client.clientId,
    });
    const engine = new ElfSyncEngine({
      profileDir: path.join(temp, 'profile'),
      storage: adapter,
      deviceName: 'DRIVE-TEST-PC',
      quietMs: 50,
      kdfOverrides: { opsLimit: 1, memLimitBytes: 16 * 1024 * 1024 },
      queueTickMs: 50,
      retryBaseMs: 250,
      retryMaxMs: 2000,
    });
    try {
      await engine.init();
      await engine.setupNewVault({
        password: 'Real drive test passphrase 42!',
        clientId: client.clientId,
      });
      await engine.addItem(source);
      const started = Date.now();
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const item = engine.getItems()[0];
        if (item?.status === 'backed_up' && engine.getRawState().uploadQueue.length === 0) break;
        await engine.backupNow();
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(engine.getItems()[0]!.status).toBe('backed_up');
      expect(Date.now() - started).toBeLessThan(60_000);

      const browse = await engine.browseBackup();
      expect(browse).toHaveLength(1);
      const summary = await engine.restore({
        mode: 'download',
        selections: [{ fileId: browse[0]!.fileId }],
        targetDir: path.join(temp, 'restored'),
      });
      expect(summary.failed).toHaveLength(0);
      expect(await readFile(summary.restored[0]!.path, 'utf8')).toBe(secret);
      expect(hashContent(new Uint8Array(await readFile(summary.restored[0]!.path)))).toBe(
        browse[0]!.contentHash,
      );

      const listed = await adapter.list();
      expect(listed.map((object) => object.path)).toContain('README.txt');
      expect(listed.map((object) => object.path)).toContain('vault.json');
      expect(listed.some((object) => object.path.endsWith('/drive-real.txt.enc'))).toBe(true);
    } finally {
      await engine.shutdown().catch(() => undefined);
      await adapter.deleteRootForTest().catch(() => undefined);
      await rm(temp, { recursive: true, force: true });
    }
  });
});
