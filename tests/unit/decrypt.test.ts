import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decryptOfflineFile,
  formatOfflineList,
  openOfflineFolder,
} from '../../packages/engine/src/decrypt';
import {
  ObjectIntegrityError,
  parseEnvelope,
} from '../../packages/engine/src/objects';
import { VaultError } from '../../packages/engine/src/vault';
import {
  TEST_PASSWORD,
  cleanupRoots,
  createEngineHarness,
  exportDriveToFolder,
  makeClock,
  snapshotDirectory,
  waitForQueueEmpty,
} from '../helpers/engine-harness';

const CLI_PATH = path.resolve('packages/decrypt-cli/src/main.ts');

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-decrypt-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
  await cleanupRoots();
});

function runCli(
  args: string[],
  env: Record<string, string | undefined> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ELFSYNC_PASSWORD: undefined, ELFSYNC_RECOVERY_KEY: undefined, ...env },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('offline decryption tool', () => {
  it('restores one downloaded file with vault.json, using the password or recovery key', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'notes.txt');
    await writeFile(source, 'offline single file secret');

    const harness = await createEngineHarness({ setup: false, quietMs: 40 });
    const created = await harness.engine.setupNewVault({ password: TEST_PASSWORD });
    const recoveryKey = created.recoveryKey;
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);

    const exported = path.join(tempRoot, 'exported');
    await exportDriveToFolder(harness.driveDir, exported);
    const vaultPath = path.join(exported, 'vault.json');
    // Locate the actual stored file by its readable suffix rather than guessing drive segments.
    const allFiles = await readdir(path.join(exported, 'files'), { recursive: true, withFileTypes: true });
    const encryptedRelative = allFiles
      .filter((entry) => entry.isFile() && entry.name === 'notes.txt.enc')
      .map((entry) => path.join(entry.parentPath, entry.name))[0]!;
    expect(encryptedRelative).toBeTruthy();
    const singleDir = path.join(tempRoot, 'single');
    await mkdir(singleDir, { recursive: true });
    const singleEnc = path.join(singleDir, 'notes.txt.enc');
    await cp(encryptedRelative, singleEnc);
    await cp(vaultPath, path.join(singleDir, 'vault.json'));

    const withPassword = await decryptOfflineFile({
      encryptedFile: singleEnc,
      vaultPath: path.join(singleDir, 'vault.json'),
      password: TEST_PASSWORD,
    });
    expect(new TextDecoder().decode(withPassword.content)).toBe('offline single file secret');
    expect(withPassword.originalPath).toMatch(/notes\.txt\.enc$/);

    const withRecovery = await decryptOfflineFile({
      encryptedFile: singleEnc,
      vaultPath: path.join(singleDir, 'vault.json'),
      recoveryKey,
    });
    expect(new TextDecoder().decode(withRecovery.content)).toBe('offline single file secret');

    await expect(
      decryptOfflineFile({
        encryptedFile: singleEnc,
        vaultPath: path.join(singleDir, 'vault.json'),
        password: 'wrong password indeed',
      }),
    ).rejects.toMatchObject({ code: 'wrong_password' });

    // Altered encrypted file is refused.
    const envelope = JSON.parse(await readFile(singleEnc, 'utf8')) as {
      objectId: string;
      nonce: string;
      ciphertext: string;
    };
    const cipher = Buffer.from(envelope.ciphertext, 'base64');
    cipher[0] = cipher[0]! ^ 0x01;
    envelope.ciphertext = cipher.toString('base64');
    await writeFile(singleEnc, JSON.stringify(envelope));
    await expect(
      decryptOfflineFile({
        encryptedFile: singleEnc,
        vaultPath: path.join(singleDir, 'vault.json'),
        password: TEST_PASSWORD,
      }),
    ).rejects.toBeInstanceOf(ObjectIntegrityError);
    await harness.cleanup();
  });

  it('opens a whole downloaded folder, lists deleted files and older versions, and restores them', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    const folder = path.join(workspace, 'docs');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'a.txt'), 'alpha v1');
    await writeFile(path.join(folder, 'b.txt'), 'beta');
    await writeFile(path.join(folder, 'deleted.txt'), 'deleted later');

    const harness = await createEngineHarness({ setup: false, clock, quietMs: 40 });
    const created = await harness.engine.setupNewVault({ password: TEST_PASSWORD });
    const recoveryKey = created.recoveryKey;
    await harness.engine.addItem(folder);
    await waitForQueueEmpty(harness.engine);

    clock.advanceMs(11 * 60 * 1000);
    await writeFile(path.join(folder, 'a.txt'), 'alpha v2');
    await rm(path.join(folder, 'deleted.txt'));
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);

    const downloaded = path.join(tempRoot, 'downloaded');
    await exportDriveToFolder(harness.driveDir, downloaded);

    const offline = await openOfflineFolder(downloaded, { password: TEST_PASSWORD });
    expect(offline.entries).toHaveLength(3);
    const entryA = offline.entries.find((entry) => entry.relativePath === 'a.txt')!;
    const entryDeleted = offline.entries.find((entry) => entry.relativePath === 'deleted.txt')!;
    expect(entryA.versions).toHaveLength(2);
    expect(entryDeleted.deleted).toBe(true);
    expect(entryDeleted.versions.length).toBeGreaterThanOrEqual(2);

    const listing = formatOfflineList(offline);
    expect(listing).toContain('a.txt');
    expect(listing).toContain('deleted.txt [deleted]');
    expect(listing).toContain('current');

    const outDir = path.join(tempRoot, 'restored-all');
    const summary = await offline.restoreAll(outDir);
    expect(summary.failed).toHaveLength(0);
    expect(summary.restored.map((entry) => path.basename(entry.outputPath)).sort()).toEqual(
      ['a.txt', 'b.txt'].sort(),
    );
    expect(await readFile(path.join(outDir, 'a.txt'), 'utf8')).toBe('alpha v2');
    expect(await readFile(path.join(outDir, 'b.txt'), 'utf8')).toBe('beta');
    await expect(readFile(path.join(outDir, 'deleted.txt'))).rejects.toThrow();

    // Deleted files can be chosen individually.
    const deletedOut = path.join(tempRoot, 'restored-deleted.txt');
    const deletedSummary = await offline.restoreFile({
      fileId: entryDeleted.fileId,
      outputPath: deletedOut,
    });
    expect(deletedSummary.restored).toHaveLength(1);
    expect(await readFile(deletedOut, 'utf8')).toBe('deleted later');

    // Older versions can be chosen individually.
    const oldVersion = entryA.versions.find((version) => !version.current && !version.deleted)!;
    const oldOut = path.join(tempRoot, 'restored-old.txt');
    const oldSummary = await offline.restoreFile({
      fileId: entryA.fileId,
      versionId: oldVersion.versionId,
      outputPath: oldOut,
    });
    expect(oldSummary.restored).toHaveLength(1);
    expect(await readFile(oldOut, 'utf8')).toBe('alpha v1');

    // The recovery key opens the same folder with no password.
    const withRecovery = await openOfflineFolder(downloaded, { recoveryKey });
    const recoverySummary = await withRecovery.restoreAll(path.join(tempRoot, 'recovered-by-key'));
    expect(recoverySummary.failed).toHaveLength(0);
    expect(await readFile(path.join(tempRoot, 'recovered-by-key', 'a.txt'), 'utf8')).toBe('alpha v2');

    // Tamper with the current encrypted object: refused, previous version offered.
    const currentVersion = entryA.versions.find((version) => version.current)!;
    const envelope = JSON.parse(await readFile(currentVersion.encryptedFile!, 'utf8')) as {
      ciphertext: string;
    };
    const cipher = Buffer.from(envelope.ciphertext, 'base64');
    cipher[cipher.length - 1] = cipher[cipher.length - 1]! ^ 0xff;
    envelope.ciphertext = cipher.toString('base64');
    await writeFile(currentVersion.encryptedFile!, JSON.stringify(envelope));

    const tampered = await openOfflineFolder(downloaded, { password: TEST_PASSWORD });
    const tamperedEntry = tampered.entries.find((entry) => entry.relativePath === 'a.txt')!;
    const tamperedSummary = await tampered.restoreAll(path.join(tempRoot, 'tampered-out'));
    expect(tamperedSummary.failed).toHaveLength(1);
    expect(tamperedSummary.failed[0]!.previousVersionId).toBe(oldVersion.versionId);
    const fallback = await tampered.restoreFile({
      fileId: tamperedEntry.fileId,
      versionId: tamperedSummary.failed[0]!.previousVersionId,
      outputPath: path.join(tempRoot, 'fallback.txt'),
    });
    expect(fallback.restored).toHaveLength(1);
    expect(await readFile(path.join(tempRoot, 'fallback.txt'), 'utf8')).toBe('alpha v1');
    await harness.cleanup();
  });

  it('runs the standalone CLI for a single file and a whole folder without Google sign-in', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    const folder = path.join(workspace, 'cli');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'hello.txt'), 'hello from the CLI');
    await writeFile(path.join(folder, 'gone.txt'), 'deleted content');

    const harness = await createEngineHarness({ setup: false, quietMs: 40 });
    const created = await harness.engine.setupNewVault({ password: TEST_PASSWORD });
    const recoveryKey = created.recoveryKey;
    await harness.engine.addItem(folder);
    await waitForQueueEmpty(harness.engine);
    await rm(path.join(folder, 'gone.txt'));
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);

    const exported = path.join(tempRoot, 'exported-cli');
    await exportDriveToFolder(harness.driveDir, exported);
    const entries = await readdir(path.join(exported, 'files'), {
      recursive: true,
      withFileTypes: true,
    });
    const helloEnc = entries
      .filter((entry) => entry.isFile() && entry.name === 'hello.txt.enc')
      .map((entry) => path.join(entry.parentPath, entry.name))[0]!;
    const singleDir = path.join(tempRoot, 'single-cli');
    await mkdir(singleDir, { recursive: true });
    await cp(helloEnc, path.join(singleDir, 'hello.txt.enc'));
    await cp(path.join(exported, 'vault.json'), path.join(singleDir, 'vault.json'));

    const singleOut = path.join(tempRoot, 'single-restored.txt');
    const single = await runCli(
      [
        '--file',
        path.join(singleDir, 'hello.txt.enc'),
        '--vault',
        path.join(singleDir, 'vault.json'),
        '--output',
        singleOut,
        '--recovery-key',
        recoveryKey,
      ],
      {},
    );
    expect(single.code).toBe(0);
    expect(single.stdout).toContain('Restored:');
    expect(await readFile(singleOut, 'utf8')).toBe('hello from the CLI');

    const wrong = await runCli(
      [
        '--file',
        path.join(singleDir, 'hello.txt.enc'),
        '--vault',
        path.join(singleDir, 'vault.json'),
        '--output',
        path.join(tempRoot, 'should-not-exist.txt'),
      ],
      { ELFSYNC_PASSWORD: 'this is the wrong password' },
    );
    expect(wrong.code).toBe(3);
    expect(wrong.stderr).toMatch(/password/i);
    await expect(readFile(path.join(tempRoot, 'should-not-exist.txt'))).rejects.toThrow();

    const list = await runCli(['--folder', exported, '--list', '--password', TEST_PASSWORD], {});
    expect(list.code).toBe(0);
    expect(list.stdout).toContain('hello.txt');
    expect(list.stdout).toContain('gone.txt [deleted]');

    const allOut = path.join(tempRoot, 'cli-all-out');
    const all = await runCli(
      ['--folder', exported, '--all', '--output', allOut],
      { ELFSYNC_PASSWORD: TEST_PASSWORD },
    );
    expect(all.code).toBe(0);
    expect(await readFile(path.join(allOut, 'hello.txt'), 'utf8')).toBe('hello from the CLI');
    await expect(readFile(path.join(allOut, 'gone.txt'))).rejects.toThrow();
    await harness.cleanup();
  });
});
