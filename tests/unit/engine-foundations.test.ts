import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElfSyncEngine } from '../../packages/engine/src/engine';
import { FakeDriveAdapter } from '../../packages/engine/src/storage/fake-drive';
import {
  FAST_KDF,
  TEST_PASSWORD,
  cleanupRoots,
  createEngineHarness,
  readAllBytesUnder,
  snapshotDirectory,
  snapshotDrive,
  waitForQueueEmpty,
} from '../helpers/engine-harness';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-foundations-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
  await cleanupRoots();
});

describe('milestone 1 foundations: encrypted upload and restore', () => {
  it('creates the vault folder, stores no readable content, and restores a file with the password', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const sourceFile = path.join(workspace, 'notes.txt');
    const secret = 'TOP-SECRET-PLAINTEXT-9f8e7d6c-please-encrypt-me';
    await writeFile(sourceFile, `${secret}\nsecond line\n`);

    const harness = await createEngineHarness();
    await harness.engine.addItem(sourceFile);
    await waitForQueueEmpty(harness.engine);

    const state = harness.engine.getRawState();
    const item = state.items.find((entry) => entry.name === 'notes.txt');
    expect(item).toBeTruthy();
    expect(harness.engine.getItemView(item!.id)?.status).toBe('backed_up');

    const listed = await harness.drive.list();
    const paths = listed.map((entry) => entry.path);
    expect(paths).toContain('README.txt');
    expect(paths).toContain('vault.json');
    expect(paths.some((entry) => entry.endsWith('/notes.txt.enc'))).toBe(true);
    // Names and folders remain readable at the destination.
    expect(paths.some((entry) => entry.startsWith('files/OFFICE-PC/'))).toBe(true);

    const storedBytes = await readAllBytesUnder(harness.driveDir);
    for (const buffer of storedBytes) {
      expect(buffer.includes(Buffer.from(secret))).toBe(false);
      expect(buffer.includes(Buffer.from('second line'))).toBe(false);
    }

    // A new computer restores from Drive with only the password.
    const restoreHarness = await createEngineHarness({
      driveDir: harness.driveDir,
      profileDir: path.join(tempRoot, 'restored-profile'),
      deviceName: 'NEW-PC',
      setup: false,
    });
    await restoreHarness.engine.loadVaultFromRemote();
    await restoreHarness.engine.unlockWithPassword(TEST_PASSWORD);
    const browse = await restoreHarness.engine.browseBackup();
    expect(browse).toHaveLength(1);
    expect(browse[0]!.originalPath).toBe(sourceFile);

    const downloadDir = path.join(workspace, 'downloaded');
    const summary = await restoreHarness.engine.restore({
      mode: 'download',
      selections: [{ fileId: browse[0]!.fileId }],
      targetDir: downloadDir,
    });
    expect(summary.restored).toHaveLength(1);
    expect(summary.failed).toHaveLength(0);
    expect(summary.restored[0]!.path).toBe(path.join(downloadDir, 'notes.txt'));
    expect(await readFile(summary.restored[0]!.path, 'utf8')).toBe(`${secret}\nsecond line\n`);

    await harness.cleanup();
    await restoreHarness.cleanup();
  });

  it('restores with only the recovery key and writes nothing on a wrong password', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const sourceFile = path.join(workspace, 'recover.txt');
    const content = 'recover me with the printed key';
    await writeFile(sourceFile, content);

    const vaultDir = path.join(tempRoot, 'vault-with-key');
    const profileDir = path.join(vaultDir, 'profile');
    const driveDir = path.join(vaultDir, 'drive');
    const drive = new FakeDriveAdapter({ rootDir: driveDir });
    const engine = new ElfSyncEngine({
      profileDir,
      storage: drive,
      deviceName: 'SOURCE-PC',
      quietMs: 20,
      kdfOverrides: FAST_KDF,
      queueTickMs: 15,
      retryBaseMs: 15,
      retryMaxMs: 80,
    });
    await engine.init();
    const created = await engine.setupNewVault({ password: TEST_PASSWORD });
    const savedRecoveryKey = created.recoveryKey;
    await engine.addItem(sourceFile);
    await waitForQueueEmpty(engine);
    await engine.shutdown();

    const sourceBefore = await snapshotDirectory(profileDir);
    const driveBefore = await snapshotDrive(driveDir);

    const wrong = new ElfSyncEngine({
      profileDir,
      storage: new FakeDriveAdapter({ rootDir: driveDir }),
      deviceName: 'SOURCE-PC',
      quietMs: 20,
      kdfOverrides: FAST_KDF,
    });
    await wrong.init();
    await expect(wrong.unlockWithPassword('definitely the wrong password')).rejects.toMatchObject({
      code: 'wrong_password',
    });
    expect(wrong.isUnlocked()).toBe(false);
    expect(await snapshotDirectory(profileDir)).toEqual(sourceBefore);
    expect(await snapshotDrive(driveDir)).toEqual(driveBefore);
    await wrong.shutdown();

    const restorer = new ElfSyncEngine({
      profileDir: path.join(vaultDir, 'restore-profile'),
      storage: new FakeDriveAdapter({ rootDir: driveDir }),
      deviceName: 'RESTORE-PC',
      quietMs: 20,
      kdfOverrides: FAST_KDF,
    });
    await restorer.init();
    await restorer.loadVaultFromRemote();
    await restorer.unlockWithRecoveryKey(savedRecoveryKey);
    const browse = await restorer.browseBackup();
    expect(browse).toHaveLength(1);
    const summary = await restorer.restore({
      mode: 'download',
      selections: [{ fileId: browse[0]!.fileId }],
      targetDir: path.join(tempRoot, 'key-restore'),
    });
    expect(summary.restored).toHaveLength(1);
    expect(await readFile(summary.restored[0]!.path, 'utf8')).toBe(content);
    await restorer.shutdown();
  });

  it('quick-restores every current file to mapped roots and skips deleted files unless chosen', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(path.join(workspace, 'folder', 'nested'), { recursive: true });
    await writeFile(path.join(workspace, 'folder', 'a.txt'), 'alpha');
    await writeFile(path.join(workspace, 'folder', 'nested', 'b.txt'), 'beta');
    await writeFile(path.join(workspace, 'folder', 'gone.txt'), 'to be deleted');

    const harness = await createEngineHarness({ quietMs: 20 });
    await harness.engine.addItem(path.join(workspace, 'folder'));
    await waitForQueueEmpty(harness.engine);
    await rm(path.join(workspace, 'folder', 'gone.txt'));
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);

    // The whole source folder goes missing: nothing is deleted, the item pauses.
    await rm(path.join(workspace, 'folder'), { recursive: true, force: true });
    await harness.engine.reconcileAll();
    const pausedItem = harness.engine.getState().items[0]!;
    expect(pausedItem.paused).toBe(true);
    expect((await harness.engine.browseBackup()).filter((f) => !f.deleted)).toHaveLength(2);

    const restoreRoot = path.join(tempRoot, 'quick-restored');
    const restored = await harness.engine.restore({
      mode: 'quick_all',
      rootMappings: { [path.join(workspace, 'folder')]: restoreRoot },
      conflictPolicy: 'replace',
    });
    expect(restored.failed).toHaveLength(0);
    expect(restored.restored.map((entry) => entry.path).sort()).toEqual(
      [path.join(restoreRoot, 'a.txt'), path.join(restoreRoot, 'nested', 'b.txt')].sort(),
    );
    expect(await readFile(path.join(restoreRoot, 'a.txt'), 'utf8')).toBe('alpha');
    expect(await readFile(path.join(restoreRoot, 'nested', 'b.txt'), 'utf8')).toBe('beta');
    await expect(readFile(path.join(restoreRoot, 'gone.txt'))).rejects.toThrow();

    // Deleted files can still be chosen individually.
    const all = await harness.engine.browseBackup();
    const gone = all.find((entry) => entry.relativePath === 'gone.txt')!;
    expect(gone.deleted).toBe(true);
    const restoredDeleted = await harness.engine.restore({
      mode: 'quick_selected',
      selections: [{ fileId: gone.fileId }],
      rootMappings: { [path.join(workspace, 'folder')]: restoreRoot },
      conflictPolicy: 'replace',
    });
    expect(restoredDeleted.restored).toHaveLength(1);
    expect(await readFile(path.join(restoreRoot, 'gone.txt'), 'utf8')).toBe('to be deleted');
    await harness.cleanup();
  });
});
