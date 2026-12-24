import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupRoots,
  createEngineHarness,
  makeClock,
  waitForQueueEmpty,
} from '../helpers/engine-harness';
import { snapshotDirectory } from '../helpers/engine-harness';
import {
  mapOriginalRoot,
  suggestMappedRoot,
} from '../../packages/engine/src/paths';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-restore-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
  await cleanupRoots();
});

describe('milestone 3: restore rules, path mapping and integrity', () => {
  it('reproduces empty files, non-English names, long paths and read-only files with identical hashes', async () => {
    const folder = path.join(tempRoot, 'source', '树');
    const longRelative = path.join(
      'a-very-long-directory-name-one',
      'a-very-long-directory-name-two',
      'a-very-long-directory-name-three',
      'a-very-long-directory-name-four',
      'файл-日本語-notes.txt',
    );
    const longPath = path.join(folder, ...longRelative.split(path.sep));
    await mkdir(path.dirname(longPath), { recursive: true });
    await writeFile(path.join(folder, 'empty.txt'), '');
    await writeFile(longPath, 'non-English content with unicode: café 日本語 файл');
    const readOnly = path.join(folder, 'read-only.txt');
    await writeFile(readOnly, 'read only contents');
    await chmod(readOnly, 0o444);

    const harness = await createEngineHarness({ quietMs: 40 });
    const item = await harness.engine.addItem(folder);
    await waitForQueueEmpty(harness.engine);
    const files = await harness.engine.browseBackup();
    expect(files).toHaveLength(3);

    const restoreRoot = path.join(tempRoot, 'restored', '树');
    const summary = await harness.engine.restore({
      mode: 'quick_all',
      rootMappings: { [folder]: restoreRoot },
      conflictPolicy: 'replace',
    });
    expect(summary.failed).toHaveLength(0);
    expect(summary.restored).toHaveLength(3);
    const before = await snapshotDirectory(folder);
    const after = await snapshotDirectory(restoreRoot);
    expect(after).toEqual(before);
    expect(await readFile(path.join(restoreRoot, 'empty.txt'), 'utf8')).toBe('');
    expect(await readFile(path.join(restoreRoot, 'read-only.txt'), 'utf8')).toBe('read only contents');
    expect((await stat(path.join(restoreRoot, 'read-only.txt'))).isFile()).toBe(true);
    expect(harness.engine.getItemView(item.id)!.status).toBe('backed_up');
    await harness.cleanup();
  });

  it('asks about existing files once, then supports skip, keep both and replace', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'notes.txt');
    await writeFile(source, 'backup version');
    const harness = await createEngineHarness({ quietMs: 40 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const browse = await harness.engine.browseBackup();

    const targetRoot = path.join(tempRoot, 'target');
    await mkdir(targetRoot, { recursive: true });
    const target = path.join(targetRoot, 'notes.txt');
    await writeFile(target, 'existing different content');

    const mapping = { [path.dirname(source)]: targetRoot };
    const ask = await harness.engine.restore({
      mode: 'quick_selected',
      selections: [{ fileId: browse[0]!.fileId }],
      rootMappings: mapping,
      conflictPolicy: 'ask',
    });
    expect(ask.restored).toHaveLength(0);
    expect(ask.needsDecision).toHaveLength(1);
    expect(ask.needsDecision[0]!.path).toBe(target);
    expect(await readFile(target, 'utf8')).toBe('existing different content');

    const skip = await harness.engine.restore({
      mode: 'quick_selected',
      selections: [{ fileId: browse[0]!.fileId }],
      rootMappings: mapping,
      conflictPolicy: 'skip',
    });
    expect(skip.skipped).toHaveLength(1);
    expect(skip.skipped[0]!.reason).toMatch(/already exists/i);
    expect(await readFile(target, 'utf8')).toBe('existing different content');

    const keepBoth = await harness.engine.restore({
      mode: 'quick_selected',
      selections: [{ fileId: browse[0]!.fileId }],
      rootMappings: mapping,
      conflictPolicy: 'keep_both',
    });
    expect(keepBoth.restored).toHaveLength(1);
    const copyPath = keepBoth.restored[0]!.path;
    expect(copyPath).not.toBe(target);
    expect(copyPath).toMatch(/notes \(restored copy 1\)\.txt$/);
    expect(await readFile(copyPath, 'utf8')).toBe('backup version');
    expect(await readFile(target, 'utf8')).toBe('existing different content');

    const replace = await harness.engine.restore({
      mode: 'quick_selected',
      selections: [{ fileId: browse[0]!.fileId }],
      rootMappings: mapping,
      conflictPolicy: 'replace',
    });
    expect(replace.restored).toHaveLength(1);
    expect(replace.failed).toHaveLength(0);
    expect(await readFile(target, 'utf8')).toBe('backup version');
    await harness.cleanup();
  });

  it('proposes mapped roots when the Windows username or drive letter changes', async () => {
    expect(suggestMappedRoot('C:\\Users\\OldName\\Documents', 'C:\\Users\\NewName', 'NewName')).toBe(
      'C:\\Users\\NewName\\Documents',
    );
    expect(suggestMappedRoot('D:\\Projects\\ElfSync', 'C:\\Users\\NewName', 'NewName')).toBe(
      'D:\\Projects\\ElfSync',
    );
    const mapping = {
      'C:\\Users\\OldName': 'D:\\Restore\\Users\\OldName',
    };
    expect(mapOriginalRoot('C:\\Users\\OldName\\Documents', mapping)).toBe(
      'D:\\Restore\\Users\\OldName\\Documents',
    );
  });

  it('refuses an altered object and offers the previous version, which restores cleanly', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'important.txt');
    await writeFile(source, 'good version one');
    const harness = await createEngineHarness({ clock, quietMs: 40 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const file = harness.engine.getRawState().files.find((entry) => entry.itemId === item.id)!;
    const v1 = harness.engine.getRawState().versions.find((version) => version.fileId === file.id)!;

    clock.advanceMs(11 * 60 * 1000);
    await writeFile(source, 'good version two');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const v2 = harness.engine
      .getRawState()
      .versions.find((version) => version.fileId === file.id && version.id !== v1.id)!;
    expect(v2.storageId).toBeTruthy();

    // Simulate Drive corruption: alter ciphertext bytes while keeping the envelope JSON valid.
    const blobPath = path.join(harness.driveDir, 'blobs', `${v2.storageId}.bin`);
    const envelope = JSON.parse(await readFile(blobPath, 'utf8')) as { ciphertext: string };
    const bytes = Buffer.from(envelope.ciphertext, 'base64');
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    envelope.ciphertext = bytes.toString('base64');
    await writeFile(blobPath, JSON.stringify(envelope));

    const browse = await harness.engine.browseBackup();
    expect(browse[0]!.currentVersionId).toBe(v2.id);
    const outDir = path.join(tempRoot, 'damaged-restore');
    const failed = await harness.engine.restore({
      mode: 'download',
      selections: [{ fileId: file.id }],
      targetDir: outDir,
    });
    expect(failed.restored).toHaveLength(0);
    expect(failed.failed).toHaveLength(1);
    expect(failed.failed[0]!.reason).toMatch(/integrity|altered|authenticated/i);
    expect(failed.failed[0]!.previousVersionId).toBe(v1.id);
    await expect(readFile(path.join(outDir, 'important.txt'))).rejects.toThrow();

    const recovered = await harness.engine.restore({
      mode: 'download',
      selections: [{ fileId: file.id, versionId: failed.failed[0]!.previousVersionId }],
      targetDir: outDir,
    });
    expect(recovered.restored).toHaveLength(1);
    expect(await readFile(path.join(outDir, 'important.txt'), 'utf8')).toBe('good version one');
    await harness.cleanup();
  });

  it('rejects a swapped encrypted object with another valid object from the same vault', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const sourceA = path.join(workspace, 'a.txt');
    const sourceB = path.join(workspace, 'b.txt');
    await writeFile(sourceA, 'file A');
    await writeFile(sourceB, 'file B');
    const harness = await createEngineHarness({ quietMs: 40 });
    const itemA = await harness.engine.addItem(sourceA);
    const itemB = await harness.engine.addItem(sourceB);
    await waitForQueueEmpty(harness.engine);
    const fileA = harness.engine.getRawState().files.find((entry) => entry.itemId === itemA.id)!;
    const fileB = harness.engine.getRawState().files.find((entry) => entry.itemId === itemB.id)!;
    const versionA = harness.engine.getRawState().versions.find((v) => v.fileId === fileA.id)!;
    const versionB = harness.engine.getRawState().versions.find((v) => v.fileId === fileB.id)!;

    // Put B's still-valid encrypted object where A's object is expected.
    const bytesA = await readFile(path.join(harness.driveDir, 'blobs', `${versionA.storageId}.bin`));
    const bytesB = await readFile(path.join(harness.driveDir, 'blobs', `${versionB.storageId}.bin`));
    await writeFile(path.join(harness.driveDir, 'blobs', `${versionA.storageId}.bin`), bytesB);
    await writeFile(path.join(harness.driveDir, 'blobs', `${versionB.storageId}.bin`), bytesA);

    const summary = await harness.engine.restore({
      mode: 'download',
      selections: [{ fileId: fileA.id }],
      targetDir: path.join(tempRoot, 'swapped-out'),
    });
    expect(summary.restored).toHaveLength(0);
    expect(summary.failed).toHaveLength(1);
    expect(summary.failed[0]!.reason).toMatch(/integrity|ID|authenticated|altered/i);
    await harness.cleanup();
  });

  it('restoring an old version creates a new current version so a rollback can be undone', async () => {
    const clock = makeClock();
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'rollback.txt');
    await writeFile(source, 'first');
    const harness = await createEngineHarness({ clock, quietMs: 1000 });
    const item = await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const file = harness.engine.getRawState().files.find((entry) => entry.itemId === item.id)!;
    const v1 = harness.engine.getRawState().versions.find((version) => version.fileId === file.id)!;

    clock.advanceMs(11 * 60 * 1000);
    await writeFile(source, 'second');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    const v2 = harness.engine
      .getRawState()
      .versions.find((version) => version.fileId === file.id && version.id !== v1.id)!;

    // Quick-restore v1 over the protected path, then let the engine back it up.
    const summary = await harness.engine.restore({
      mode: 'quick_selected',
      selections: [{ fileId: file.id, versionId: v1.id }],
      conflictPolicy: 'replace',
    });
    expect(summary.restored).toHaveLength(1);
    await harness.engine.backupNow();
    await waitForQueueEmpty(harness.engine);
    expect(await readFile(source, 'utf8')).toBe('first');

    const detail = harness.engine.getItemDetail(item.id)!;
    const versions = detail.files[0]!.versions;
    expect(versions).toHaveLength(3);
    const current = versions.find((version) => version.isCurrent)!;
    expect(current.id).not.toBe(v1.id);
    expect(current.id).not.toBe(v2.id);
    expect(current.size).toBe(Buffer.byteLength('first'));
    expect(versions.some((version) => version.id === v2.id)).toBe(true);
    expect(versions.some((version) => version.id === v1.id)).toBe(true);
    expect((await harness.engine.previewVersion(current.id)).text).toBe('first');
    await harness.cleanup();
  });

  it('prints plaintext README recovery steps and never puts keys in logs or activity', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'secret.txt');
    await writeFile(source, 'never-log-this-content');
    const harness = await createEngineHarness({ quietMs: 40 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);
    const readme = (await harness.drive.list()).find((object) => object.path === 'README.txt')!;
    const readmeText = new TextDecoder().decode(await harness.drive.get(readme.id));
    expect(readmeText).toMatch(/RESTORE WITH THE ELFSYNC APP/i);
    expect(readmeText).toMatch(/WITHOUT THE APP OR GOOGLE SIGN-IN/i);
    expect(readmeText).toMatch(/recovery key/i);
    const activity = JSON.stringify(harness.engine.getActivity());
    expect(activity).not.toContain('never-log-this-content');
    expect(activity).not.toContain('correct horse battery staple');
    expect(activity).not.toContain(tempRoot);
    await harness.cleanup();
  });
});
