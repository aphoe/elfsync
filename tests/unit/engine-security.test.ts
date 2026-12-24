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
  makeClock,
  waitForQueueEmpty,
} from '../helpers/engine-harness';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-security-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  await cleanupRoots();
});

describe('password change, vault key replacement and restore check', () => {
  it('changes the password without re-uploading files and keeps the recovery key valid', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'secret.txt');
    await writeFile(source, 'protected content');
    const harness = await createEngineHarness({ setup: false, quietMs: 40 });
    const created = await harness.engine.setupNewVault({ password: TEST_PASSWORD });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const fileVersion = harness.engine.getRawState().versions[0]!;
    const fileStorageId = fileVersion.storageId;
    const oldVaultObjects = (await harness.drive.list()).filter((o) => o.path === 'vault.json');

    await harness.engine.changePassword('A brand new passphrase 42!');
    expect(await harness.engine.verifyPassword('A brand new passphrase 42!')).toBe(true);
    expect(await harness.engine.verifyPassword(TEST_PASSWORD)).toBe(false);
    const newVaultObjects = (await harness.drive.list()).filter((o) => o.path === 'vault.json');
    expect(newVaultObjects).toHaveLength(1);
    expect(newVaultObjects[0]!.id).not.toBe(oldVaultObjects[0]!.id);
    await expect(harness.drive.get(oldVaultObjects[0]!.id)).rejects.toMatchObject({ kind: 'not_found' });
    // Content object was not re-uploaded.
    expect(harness.engine.getRawState().versions[0]!.storageId).toBe(fileStorageId);
    expect(await harness.drive.get(fileStorageId!)).toBeTruthy();

    await harness.engine.shutdown();
    const next = new ElfSyncEngine({
      profileDir: path.join(tempRoot, 'profile-next'),
      storage: new FakeDriveAdapter({ rootDir: harness.driveDir }),
      deviceName: 'NEXT-PC',
      quietMs: 40,
      kdfOverrides: FAST_KDF,
    });
    await next.init();
    await next.loadVaultFromRemote();
    await expect(next.unlockWithPassword(TEST_PASSWORD)).rejects.toMatchObject({ code: 'wrong_password' });
    await next.unlockWithPassword('A brand new passphrase 42!');
    const browse = await next.browseBackup();
    expect(browse).toHaveLength(1);
    const restored = await next.restore({
      mode: 'download',
      selections: [{ fileId: browse[0]!.fileId }],
      targetDir: path.join(tempRoot, 'restored'),
    });
    expect(await readFile(restored.restored[0]!.path, 'utf8')).toBe('protected content');

    // The original recovery key still unlocks the vault after a normal change.
    const recovery = new ElfSyncEngine({
      profileDir: path.join(tempRoot, 'profile-recovery'),
      storage: new FakeDriveAdapter({ rootDir: harness.driveDir }),
      deviceName: 'RECOVERY-PC',
      quietMs: 40,
      kdfOverrides: FAST_KDF,
    });
    await recovery.init();
    await recovery.loadVaultFromRemote();
    await recovery.unlockWithRecoveryKey(created.recoveryKey);
    expect(recovery.isUnlocked()).toBe(true);
    await newerShutdown(recovery);
    await newerShutdown(next);
  });

  it('replaces the vault key, re-encrypts everything, replaces records and issues a new recovery key', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'rekey.txt');
    await writeFile(source, 'first secret');
    const harness = await createEngineHarness({ setup: false, clock, quietMs: 40 });
    const created = await harness.engine.setupNewVault({ password: TEST_PASSWORD });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    clock.advanceMs(11 * 60 * 1000);
    await writeFile(source, 'second secret after rekey test');
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const oldVaultId = (await harness.drive.list()).find((o) => o.path === 'vault.json')!.id;
    const oldVersions = harness.engine.getRawState().versions.map((v) => ({
      id: v.id,
      storageId: v.storageId,
      objectId: v.objectId,
      hash: v.contentHash,
    }));
    const oldContentIds = oldVersions.map((v) => v.storageId!).filter(Boolean);

    const replaced = await harness.engine.replaceVaultKey('New password after leak 42!');
    expect(replaced.recoveryKey).not.toBe(created.recoveryKey);
    expect(replaced.recoveryKey.replace(/[^0-9A-F]/gi, '')).toHaveLength(64);
    const newVersions = harness.engine.getRawState().versions.map((v) => ({
      id: v.id,
      storageId: v.storageId,
      objectId: v.objectId,
      hash: v.contentHash,
    }));
    expect(newVersions).toHaveLength(2);
    for (const old of oldVersions) {
      const now = newVersions.find((v) => v.id === old.id)!;
      expect(now.hash).toBe(old.hash);
      expect(now.objectId).not.toBe(old.objectId);
      expect(now.storageId).not.toBe(old.storageId);
      await expect(harness.drive.get(old.storageId!)).rejects.toMatchObject({ kind: 'not_found' });
    }
    const listed = await harness.drive.list();
    expect(listed.filter((o) => o.path === 'vault.json')).toHaveLength(1);
    expect(listed.find((o) => o.path === 'vault.json')!.id).not.toBe(oldVaultId);
    await expect(harness.drive.get(oldVaultId)).rejects.toMatchObject({ kind: 'not_found' });
    expect(listed.filter((o) => o.path.startsWith('records/'))).toHaveLength(1);
    expect(listed.filter((o) => o.path.startsWith('snapshots/'))).toHaveLength(1);
    for (const oldContent of oldContentIds) {
      await expect(harness.drive.get(oldContent)).rejects.toMatchObject({ kind: 'not_found' });
    }
    expect(await harness.engine.verifyPassword('New password after leak 42!')).toBe(true);
    expect(await harness.engine.verifyPassword(TEST_PASSWORD)).toBe(false);
    await harness.engine.shutdown();

    // A fresh computer can rebuild from the new baseline and restore with the new secret.
    const fresh = new ElfSyncEngine({
      profileDir: path.join(tempRoot, 'profile-fresh'),
      storage: new FakeDriveAdapter({ rootDir: harness.driveDir }),
      deviceName: 'FRESH-PC',
      quietMs: 40,
      kdfOverrides: FAST_KDF,
    });
    await fresh.init();
    await fresh.loadVaultFromRemote();
    await expect(fresh.unlockWithPassword(TEST_PASSWORD)).rejects.toMatchObject({ code: 'wrong_password' });
    await expect(fresh.unlockWithRecoveryKey(created.recoveryKey)).rejects.toMatchObject({
      code: 'invalid_recovery_key',
    });
    await fresh.unlockWithPassword('New password after leak 42!');
    const browse = await fresh.browseBackup();
    expect(browse).toHaveLength(1);
    expect(browse[0]!.versions).toHaveLength(2);
    const current = browse[0]!.versions.find((version) => version.isCurrent)!;
    expect((await fresh.previewVersion(current.id)).text).toBe('second secret after rekey test');
    const old = browse[0]!.versions.find((version) => !version.isCurrent)!;
    expect((await fresh.previewVersion(old.id)).text).toBe('first secret');
    await fresh.shutdown();

    const freshRecovery = new ElfSyncEngine({
      profileDir: path.join(tempRoot, 'profile-fresh-recovery'),
      storage: new FakeDriveAdapter({ rootDir: harness.driveDir }),
      deviceName: 'FRESH-RECOVERY',
      quietMs: 40,
      kdfOverrides: FAST_KDF,
    });
    await freshRecovery.init();
    await freshRecovery.loadVaultFromRemote();
    await freshRecovery.unlockWithRecoveryKey(replaced.recoveryKey);
    expect(freshRecovery.isUnlocked()).toBe(true);
    await freshRecovery.shutdown();
  });

  it('runs an opt-in restore check by downloading and decrypting random files', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'check.txt');
    await writeFile(source, 'check me');
    const harness = await createEngineHarness({ quietMs: 40 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const disabled = await harness.engine.checkMonthlyRestoreCheck();
    expect(disabled).toEqual({ checked: 0, passed: 0, failed: 0 });
    await harness.engine.updateSettings({ monthlyRestoreCheck: true });
    const result = await harness.engine.checkMonthlyRestoreCheck();
    expect(result.checked).toBeGreaterThan(0);
    expect(result.passed).toBe(result.checked);
    expect(result.failed).toBe(0);
    expect(harness.engine.getActivity().some((event) => /Restore check/.test(event.message))).toBe(true);
  });
});

async function newerShutdown(engine: ElfSyncEngine): Promise<void> {
  await engine.shutdown().catch(() => undefined);
}
