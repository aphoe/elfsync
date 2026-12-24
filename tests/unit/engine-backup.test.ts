import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElfSyncEngine } from '../../packages/engine/src/engine';
import { FakeDriveAdapter } from '../../packages/engine/src/storage/fake-drive';
import { DiskFullError } from '../../packages/engine/src/state';
import type { NotifyEvent } from '../../packages/engine/src/types';
import {
  FAST_KDF,
  TEST_PASSWORD,
  cleanupRoots,
  createEngineHarness,
  makeClock,
  waitFor,
  waitForQueueEmpty,
} from '../helpers/engine-harness';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-backup-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
  await cleanupRoots();
});

function contentObjects(objects: Array<{ path: string }>, needle: string): Array<{ path: string }> {
  return objects.filter(
    (object) =>
      object.path.includes(needle) &&
      (object.path.startsWith('files/') ||
        object.path.startsWith('history/') ||
        object.path.startsWith('deleted/')),
  );
}

describe('milestone 2: watcher, queue, versions, deletions and ignore rules', () => {
  it('uploads a saved 100 KB text edit through the watcher within 10 seconds', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'large-note.txt');
    await writeFile(source, 'initial\n');

    const harness = await createEngineHarness({ quietMs: 2000 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const itemId = harness.engine.getItems()[0]!.id;
    const before = harness.engine.getItemDetail(itemId)!.files[0]!.versions.length;

    const payload = '0123456789abcdef'.repeat(6400) + '\n'; // 102,401 bytes
    expect(Buffer.byteLength(payload)).toBeGreaterThan(100 * 1024);
    const started = Date.now();
    await writeFile(source, payload);

    await waitFor(
      () => harness.engine.getItemDetail(itemId)?.files[0]?.versions.length === before + 1,
      10_000,
    );
    await waitForQueueEmpty(harness.engine);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(10_000);

    const detail = harness.engine.getItemDetail(itemId)!;
    expect(detail.item.status).toBe('backed_up');
    expect(detail.files[0]!.versions.find((version) => version.isCurrent)!.size).toBe(
      Buffer.byteLength(payload),
    );
    const objects = await harness.drive.list();
    expect(contentObjects(objects, 'large-note.txt').length).toBe(2);
    await harness.cleanup();
  });

  it('waits for the file to be quiet so a half-written file is never uploaded', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'draft.txt');
    await writeFile(source, 'v0');

    const harness = await createEngineHarness({ quietMs: 250 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const itemId = harness.engine.getItems()[0]!.id;

    await writeFile(source, 'half-written');
    await new Promise((resolve) => setTimeout(resolve, 100));
    await writeFile(source, 'complete content');
    const doneWriting = Date.now();
    await waitFor(() => harness.engine.getItemDetail(itemId)?.files[0]?.versions.length === 2, 5000);
    await waitForQueueEmpty(harness.engine);
    expect(Date.now() - doneWriting).toBeGreaterThanOrEqual(200);

    const versions = harness.engine.getItemDetail(itemId)!.files[0]!.versions;
    expect(versions).toHaveLength(2);
    const restored = await harness.engine.previewVersion(versions.find((version) => version.isCurrent)!.id);
    expect(restored.text).toBe('complete content');
    await harness.cleanup();
  });

  it('stops when the content hash has not changed', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'same.txt');
    await writeFile(source, 'same content');
    const harness = await createEngineHarness({ quietMs: 50 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const itemId = harness.engine.getItems()[0]!.id;
    const coordinate = harness.engine.getRawState().files.find((file) => file.itemId === itemId)!;
    expect(harness.engine.getRawState().versions.filter((v) => v.fileId === coordinate.id)).toHaveLength(1);

    // New modified time, identical bytes: hash stops a duplicate version.
    await writeFile(source, 'same content');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getRawState().versions.filter((v) => v.fileId === coordinate.id)).toHaveLength(1);

    await writeFile(source, 'different content');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getRawState().versions.filter((v) => v.fileId === coordinate.id)).toHaveLength(2);
    await harness.cleanup();
  });

  it('keeps queueing offline and uploads the latest state when the connection returns', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'offline.txt');
    await writeFile(source, 'online');
    const harness = await createEngineHarness({ quietMs: 40 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const itemId = harness.engine.getItems()[0]!.id;

    harness.drive.setFaults({ offline: true });
    await writeFile(source, 'offline edit one');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    expect(harness.engine.getItemView(itemId)!.status).toBe('waiting_for_connection');
    expect(harness.engine.getRawState().uploadQueue.length).toBeGreaterThan(0);

    // A repeated scan while offline must not create duplicate queued versions.
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    const queuedBefore = harness.engine.getRawState().uploadQueue.length;
    expect(queuedBefore).toBe(1);

    harness.drive.clearFaults();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const detail = harness.engine.getItemDetail(itemId)!;
    expect(detail.item.status).toBe('backed_up');
    const versions = detail.files[0]!.versions;
    const current = versions.find((version) => version.isCurrent)!;
    expect(current.size).toBe(Buffer.byteLength('offline edit one'));
    expect((await harness.engine.previewVersion(current.id)).text).toBe('offline edit one');
    expect(versions.filter((version) => version.size === Buffer.byteLength('offline edit one'))).toHaveLength(1);
    await harness.cleanup();
  });

  it('backs up edits made while the app was closed when it returns', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'closed.txt');
    await writeFile(source, 'before closing');
    const harness = await createEngineHarness({ quietMs: 30 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    await harness.engine.shutdown();

    await writeFile(source, 'made while app was closed');
    const next = new ElfSyncEngine({
      profileDir: harness.profileDir,
      storage: new FakeDriveAdapter({ rootDir: harness.driveDir }),
      deviceName: 'OFFICE-PC',
      quietMs: 30,
      kdfOverrides: FAST_KDF,
      queueTickMs: 15,
      retryBaseMs: 15,
      retryMaxMs: 80,
    });
    await next.init();
    await next.unlockWithPassword(TEST_PASSWORD);
    await next.reconcileAll();
    await next.backupNow();
    await waitForQueueEmpty(next);
    const item = next.getItems()[0]!;
    const detail = next.getItemDetail(item.id)!;
    const latest = detail.files[0]!.versions.find((version) => version.isCurrent)!;
    expect((await next.previewVersion(latest.id)).text).toBe('made while app was closed');
    await next.shutdown();
  });

  it('does not duplicate jobs when an offline folder is scanned repeatedly', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    await writeFile(path.join(workspace, 'one.txt'), 'one');
    await writeFile(path.join(workspace, 'two.txt'), 'two');
    const harness = await createEngineHarness({ quietMs: 40 });
    harness.drive.setFaults({ offline: true });
    const item = await harness.engine.addItem(workspace);
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    const countBefore = harness.engine.getRawState().uploadQueue.length;
    expect(countBefore).toBeGreaterThan(0);
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    expect(harness.engine.getRawState().uploadQueue.length).toBe(countBefore);

    harness.drive.clearFaults();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const detail = harness.engine.getItemDetail(item.id)!;
    expect(detail.files).toHaveLength(2);
    for (const file of detail.files) {
      expect(file.versions.filter((version) => version.isCurrent)).toHaveLength(1);
      expect(file.versions).toHaveLength(1);
    }
    await harness.cleanup();
  });

  it('applies default and custom ignore rules, previews them, and never reads a project .gitignore', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(path.join(workspace, 'node_modules', 'pkg'), { recursive: true });
    await mkdir(path.join(workspace, '.git'), { recursive: true });
    await mkdir(path.join(workspace, 'src'), { recursive: true });
    await writeFile(path.join(workspace, 'node_modules', 'pkg', 'index.js'), 'ignored');
    await writeFile(path.join(workspace, '.git', 'config'), 'ignored');
    await writeFile(path.join(workspace, 'src', 'app.ts'), 'kept');
    await writeFile(path.join(workspace, '.env'), 'SECRET=keep-me');
    await writeFile(path.join(workspace, 'scratch.tmp'), 'ignored');
    await writeFile(path.join(workspace, 'src', '.gitignore'), '.env\n*.ts\n');
    await writeFile(path.join(workspace, 'Thumbs.db'), 'ignored');

    const harness = await createEngineHarness({ quietMs: 50 });
    const item = await harness.engine.addItem(workspace);
    await waitForQueueEmpty(harness.engine);

    const preview = await harness.engine.previewIgnoreRules(item.id);
    expect(preview.skipped.sort()).toEqual(
      ['.git/config', 'Thumbs.db', 'node_modules/pkg/index.js', 'scratch.tmp'].sort(),
    );
    expect(preview.kept).toEqual(expect.arrayContaining(['.env', 'src/.gitignore', 'src/app.ts']));

    const backup = await harness.engine.browseBackup();
    expect(backup.map((entry) => entry.relativePath).sort()).toEqual(
      ['.env', 'src/.gitignore', 'src/app.ts'].sort(),
    );

    await harness.engine.setIgnoreRules(item.id, [
      ...item.ignoreRules,
      '*.ts',
    ]);
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    // Existing backup is not deleted by a new ignore rule; new files matching it are skipped.
    await mkdir(path.join(workspace, 'src', 'new'), { recursive: true });
    await writeFile(path.join(workspace, 'src', 'new', 'skipped.ts'), 'skip me');
    await writeFile(path.join(workspace, 'src', 'new', 'kept.txt'), 'keep me');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const after = await harness.engine.browseBackup();
    expect(after.map((entry) => entry.relativePath)).toContain('src/new/kept.txt');
    expect(after.map((entry) => entry.relativePath)).not.toContain('src/new/skipped.ts');
    await harness.cleanup();
  });

  it('keeps 10 versions, groups saves within 10 minutes, and removes only the oldest on the 11th', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'retention.txt');
    const other = path.join(workspace, 'other.txt');
    await writeFile(source, 'version 0');
    await writeFile(other, 'other file');
    const harness = await createEngineHarness({ clock, quietMs: 30 });
    const item = await harness.engine.addItem(source);
    const otherItem = await harness.engine.addItem(other);
    await waitForQueueEmpty(harness.engine);
    const file = harness.engine.getRawState().files.find((entry) => entry.itemId === item.id)!;
    const otherFile = harness.engine.getRawState().files.find((entry) => entry.itemId === otherItem.id)!;
    const firstVersion = harness.engine.getRawState().versions.find((v) => v.fileId === file.id)!;
    const firstStorageId = firstVersion.storageId!;
    const otherVersion = harness.engine.getRawState().versions.find((v) => v.fileId === otherFile.id)!;

    let firstGone = false;
    for (let index = 1; index <= 11; index += 1) {
      clock.advanceMs(11 * 60 * 1000);
      await writeFile(source, `version ${index}`);
      await harness.engine.reconcileAll();
      await harness.engine.backupNow();
      await waitForQueueEmpty(harness.engine);
      const versions = harness.engine.getRawState().versions.filter((v) => v.fileId === file.id);
      if (!versions.some((v) => v.id === firstVersion.id)) firstGone = true;
      // Initial version is #1; the 11th upload (index 10) removes the oldest.
      if (index < 10) expect(versions).toHaveLength(index + 1);
      else expect(versions).toHaveLength(10);
    }
    expect(firstGone).toBe(true);
    const versions = harness.engine.getRawState().versions.filter((v) => v.fileId === file.id);
    expect(versions).toHaveLength(10);
    expect(versions.some((v) => v.id === firstVersion.id)).toBe(false);
    await expect(harness.drive.get(firstStorageId)).rejects.toMatchObject({ kind: 'not_found' });
    const objects = contentObjects(await harness.drive.list(), 'retention.txt');
    expect(objects).toHaveLength(10);
    expect(objects.some((object) => object.path.startsWith('files/'))).toBe(true);
    expect(objects.some((object) => object.path.startsWith('history/'))).toBe(true);

    // Nothing else was removed.
    const otherNow = harness.engine.getRawState().versions.filter((v) => v.fileId === otherFile.id);
    expect(otherNow).toHaveLength(1);
    expect((await harness.drive.get(otherVersion.storageId!)).length).toBeGreaterThan(0);
    expect(contentObjects(await harness.drive.list(), 'other.txt')).toHaveLength(1);
    await harness.cleanup();
  });

  it('groups autosaves within the same 10 minutes without evicting older history', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'autosave.txt');
    await writeFile(source, 'v0');
    const harness = await createEngineHarness({ clock, quietMs: 30 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const file = harness.engine.getRawState().files.find((entry) => entry.itemId === item.id)!;
    const v1 = harness.engine.getRawState().versions.find((v) => v.fileId === file.id)!;

    clock.advanceMs(11 * 60 * 1000);
    await writeFile(source, 'v1');
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);

    // Five autosaves in the same 10-minute window.
    for (let index = 2; index <= 6; index += 1) {
      clock.advanceMs(30 * 1000);
      await writeFile(source, `v${index}`);
      await harness.engine.reconcileAll();
      await harness.engine.backupNow();
      await waitForQueueEmpty(harness.engine);
    }
    const versions = harness.engine.getRawState().versions.filter((v) => v.fileId === file.id);
    expect(versions).toHaveLength(7); // every change was uploaded
    expect(new Set(versions.map((v) => v.versionGroupId)).size).toBe(2);
    expect(versions.some((v) => v.id === v1.id)).toBe(true);
    // History files collapse to one group's newest save for display, while all
    // uploaded objects remain available for sync history.
    await harness.cleanup();
  });

  it('keeps a deleted file restorable on day 89 and removes it after day 90', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'ephemeral.txt');
    await writeFile(source, 'keep me for 90 days');
    const harness = await createEngineHarness({ clock, quietMs: 30 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const file = harness.engine.getRawState().files.find((entry) => entry.itemId === item.id)!;
    const storageIds = harness.engine
      .getRawState()
      .versions.filter((v) => v.fileId === file.id)
      .map((v) => v.storageId)
      .filter((id): id is string => Boolean(id));

    await rm(source);
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const afterDelete = await harness.engine.browseBackup();
    expect(afterDelete[0]!.deleted).toBe(true);

    clock.advanceMs(89 * 24 * 60 * 60 * 1000);
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const at89 = await harness.engine.browseBackup();
    expect(at89).toHaveLength(1);
    expect(at89[0]!.deleted).toBe(true);
    const out = path.join(tempRoot, 'restored-at-89');
    const summary = await harness.engine.restore({
      mode: 'download',
      selections: [{ fileId: file.id }],
      targetDir: out,
    });
    expect(summary.restored).toHaveLength(1);
    expect(await readFile(summary.restored[0]!.path, 'utf8')).toBe('keep me for 90 days');

    clock.advanceMs(24 * 60 * 60 * 1000); // exactly day 90
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const at90 = await harness.engine.browseBackup();
    expect(at90).toHaveLength(0);
    expect(harness.engine.getRawState().files.some((entry) => entry.id === file.id)).toBe(false);
    for (const storageId of storageIds) {
      await expect(harness.drive.get(storageId)).rejects.toMatchObject({ kind: 'not_found' });
    }
    await harness.cleanup();
  });

  it('does not delete anything when a protected folder disappears (unplugged drive)', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(path.join(workspace, 'folder'), { recursive: true });
    await writeFile(path.join(workspace, 'folder', 'safe.txt'), 'safe');
    const harness = await createEngineHarness({ quietMs: 30 });
    const item = await harness.engine.addItem(path.join(workspace, 'folder'));
    await waitForQueueEmpty(harness.engine);
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));
    const versionsBefore = harness.engine.getRawState().versions.map((v) => ({ id: v.id, storageId: v.storageId }));
    const objectsBefore = await harness.drive.list();

    await rm(path.join(workspace, 'folder'), { recursive: true, force: true });
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    const view = harness.engine.getItemView(item.id)!;
    expect(view.paused).toBe(true);
    expect(view.pauseReason).toBe('missing_root');
    expect(view.status).toBe('paused');
    expect(harness.engine.getRawState().versions.map((v) => v.id)).toEqual(versionsBefore.map((v) => v.id));
    expect((await harness.drive.list()).map((object) => object.id).sort()).toEqual(
      objectsBefore.map((object) => object.id).sort(),
    );
    expect(notifications.some((event) => event.kind === 'root_issue')).toBe(true);
    const backup = await harness.engine.browseBackup();
    expect(backup).toHaveLength(1);
    expect(backup[0]!.deleted).toBe(false);
    await harness.cleanup();
  });

  it('pauses on mass damage before uploading the damaged batch, and resumes only when asked', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    const folder = path.join(workspace, 'many');
    await mkdir(folder, { recursive: true });
    for (let index = 0; index < 60; index += 1) {
      await writeFile(path.join(folder, `file-${String(index).padStart(2, '0')}.txt`), `original ${index}`);
    }
    const harness = await createEngineHarness({ quietMs: 5000 });
    const item = await harness.engine.addItem(folder);
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    expect(harness.engine.getItemView(item.id)!.paused).toBe(false);
    const versionCountBefore = harness.engine.getRawState().versions.length;
    expect(versionCountBefore).toBe(60);

    for (let index = 0; index < 51; index += 1) {
      await writeFile(path.join(folder, `file-${String(index).padStart(2, '0')}.txt`), `damaged ${index}`);
    }
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    const paused = harness.engine.getItemView(item.id)!;
    expect(paused.paused).toBe(true);
    expect(paused.pauseReason).toBe('mass_change');
    expect(harness.engine.getRawState().versions.length).toBe(versionCountBefore);
    expect(notifications.some((event) => event.kind === 'mass_change')).toBe(true);

    await harness.engine.resumeItem(item.id);
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const resumed = harness.engine.getItemView(item.id)!;
    expect(resumed.paused).toBe(false);
    expect(resumed.status).toBe('backed_up');
    expect(harness.engine.getRawState().versions.length).toBe(versionCountBefore + 51);
    await harness.cleanup();
  });

  it('retries locked files with increasing delays and shows an error if it stays locked', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'locked.txt');
    await writeFile(source, 'v0');
    let failuresRemaining = 2;
    let alwaysLocked = false;
    let lockFaultsEnabled = false;
    const harness = await createEngineHarness({
      quietMs: 1000,
      testHooks: {
        beforeReadFile: (absolutePath: string) => {
          if (!lockFaultsEnabled) return;
          if (path.resolve(absolutePath) !== path.resolve(source)) return;
          if (alwaysLocked) {
            const error = new Error('resource busy') as NodeJS.ErrnoException;
            error.code = 'EBUSY';
            throw error;
          }
          if (failuresRemaining > 0) {
            failuresRemaining -= 1;
            const error = new Error('resource busy') as NodeJS.ErrnoException;
            error.code = 'EBUSY';
            throw error;
          }
        },
      },
    });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    lockFaultsEnabled = true;
    await writeFile(source, 'v1');

    // Two locked reads, then success on the third attempt.
    await harness.engine.reconcileAll();
    await harness.engine.processQueue();
    await waitFor(
      () => harness.engine.getItemDetail(item.id)?.files[0]?.versions.length === 2,
      5000,
    );
    await waitForQueueEmpty(harness.engine);
    const retries = harness.engine.getActivity().filter((event) => event.type === 'retry');
    expect(retries.length).toBeGreaterThanOrEqual(2);
    expect(harness.engine.getItemView(item.id)!.error).toBeUndefined();

    // A permanently locked file shows an error after the retries.
    alwaysLocked = true;
    failuresRemaining = 0;
    await writeFile(source, 'v2');
    await harness.engine.reconcileAll();
    await harness.engine.reconcileAll();
    await harness.engine.reconcileAll();
    await waitFor(() => Boolean(harness.engine.getItemView(item.id)!.error), 4000);
    expect(harness.engine.getItemView(item.id)!.error).toMatch(/locked/i);
    expect(harness.engine.getItemView(item.id)!.status).toBe('error');
    await harness.cleanup();
  });

  it('pauses and alerts when the local disk is full', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'diskfull.txt');
    await writeFile(source, 'v0');
    let diskFull = false;
    const harness = await createEngineHarness({
      quietMs: 1000,
      testHooks: {
        beforeQueueWrite: () => {
          if (diskFull) throw new DiskFullError();
        },
      },
    });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));
    diskFull = true;
    await writeFile(source, 'v1');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    expect(harness.engine.getRawState().pausedGlobal).toBe(true);
    expect(harness.engine.getRawState().issues.diskFull).toBe(true);
    expect(harness.engine.getItemView(item.id)!.status).toBe('paused');
    expect(notifications.some((event) => event.kind === 'disk_full')).toBe(true);
    expect(harness.engine.getActivity().some((event) => /disk is full/i.test(event.message))).toBe(true);

    diskFull = false;
    harness.engine.resume();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getRawState().pausedGlobal).toBe(false);
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    await harness.cleanup();
  });

  it('keeps the queue and stops when Drive is full, then retries on request', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'full.txt');
    await writeFile(source, 'v0');
    const harness = await createEngineHarness({ quietMs: 40 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));
    harness.drive.setFaults({ full: true });
    await writeFile(source, 'v1');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    expect(harness.engine.getRawState().issues.destinationFull).toBe(true);
    expect(harness.engine.getRawState().uploadQueue.length).toBeGreaterThan(0);
    expect(harness.engine.getItemView(item.id)!.status).toBe('error');
    expect(notifications.some((event) => event.kind === 'destination_full')).toBe(true);

    harness.drive.clearFaults();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getRawState().issues.destinationFull).toBe(false);
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    await harness.cleanup();
  });

  it('notifies and keeps queueing when Google access is revoked', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'auth.txt');
    await writeFile(source, 'v0');
    const harness = await createEngineHarness({ quietMs: 40 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));
    harness.drive.setFaults({ unauthorized: true });
    await writeFile(source, 'v1');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    expect(harness.engine.getRawState().issues.authLost).toBe(true);
    expect(harness.engine.getRawState().uploadQueue.length).toBeGreaterThan(0);
    expect(notifications.some((event) => event.kind === 'auth_lost')).toBe(true);
    expect(harness.engine.getActivity().some((event) => event.type === 'auth')).toBe(true);

    harness.drive.clearFaults();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getRawState().issues.authLost).toBe(false);
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    await harness.cleanup();
  });

  it('recovers a trashed Drive folder from trash and keeps the queue', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'trash.txt');
    await writeFile(source, 'v0');
    const harness = await createEngineHarness({ quietMs: 40 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));
    harness.drive.trashRootForTest();
    await writeFile(source, 'v1');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    expect(harness.engine.getRawState().issues.rootIssue).toBe('trashed');
    expect(harness.engine.getRawState().uploadQueue.length).toBeGreaterThan(0);
    expect(notifications.some((event) => event.kind === 'root_issue')).toBe(true);

    await harness.engine.restoreRootFromTrash();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getRawState().issues.rootIssue).toBeNull();
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    expect((await harness.engine.browseBackup())[0]!.versions.length).toBe(2);
    await harness.cleanup();
  });

  it('stops and rebuilds from local files when the Drive folder was deleted', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'rebuild.txt');
    await writeFile(source, 'v0');
    const harness = await createEngineHarness({ quietMs: 40 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));
    harness.drive.deleteRootForTest();
    await writeFile(source, 'v1');
    await harness.engine.backupNow();
    expect(harness.engine.getRawState().issues.rootIssue).toBe('missing');
    expect(notifications.some((event) => event.kind === 'root_issue')).toBe(true);

    await harness.engine.rebuildFromLocal();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(harness.engine.getRawState().issues.rootIssue).toBeNull();
    const browse = await harness.engine.browseBackup();
    expect(browse).toHaveLength(1);
    expect(browse[0]!.relativePath).toBe('rebuild.txt');
    const latest = browse[0]!.versions.find((version) => version.isCurrent)!;
    expect((await harness.engine.previewVersion(latest.id)).text).toBe('v1');
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    await harness.cleanup();
  });

  it('emits a stale-backup notification after 24 hours without a successful backup', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'stale.txt');
    await writeFile(source, 'v0');
    const harness = await createEngineHarness({ clock, quietMs: 40 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const notifications: NotifyEvent[] = [];
    harness.engine.on('notify', (event: NotifyEvent) => notifications.push(event));

    clock.advanceMs(23 * 60 * 60 * 1000);
    await harness.engine.tick();
    expect(notifications.some((event) => event.kind === 'stale_backup')).toBe(false);

    clock.advanceMs(2 * 60 * 60 * 1000);
    await harness.engine.tick();
    expect(notifications.filter((event) => event.kind === 'stale_backup')).toHaveLength(1);
    await harness.engine.tick();
    expect(notifications.filter((event) => event.kind === 'stale_backup')).toHaveLength(1);

    // A routine successful upload is silent and resets the stale timer.
    await writeFile(source, 'v1');
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    clock.advanceMs(25 * 60 * 60 * 1000);
    await harness.engine.tick();
    expect(notifications.filter((event) => event.kind === 'stale_backup')).toHaveLength(2);
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    await harness.cleanup();
  });
});
