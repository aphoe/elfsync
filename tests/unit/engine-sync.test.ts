import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashContent } from '../../packages/engine/src/crypto';
import {
  TEST_PASSWORD,
  cleanupRoots,
  createEngineHarness,
  waitFor,
  waitForQueueEmpty,
  type EngineHarness,
} from '../helpers/engine-harness';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-sync-'));
});

afterEach(async () => {
  await cleanupRoots();
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 });
});

async function createSecondComputer(
  driveDir: string,
  profileDir: string,
  deviceName: string,
  options: { syncPollMs?: number; quietMs?: number } = {},
): Promise<EngineHarness> {
  const harness = await createEngineHarness({
    rootDir: path.dirname(profileDir),
    driveDir,
    profileDir,
    deviceName,
    quietMs: options.quietMs ?? 5000,
    syncPollMs: options.syncPollMs ?? 60_000,
    setup: false,
  });
  await harness.engine.loadVaultFromRemote();
  await harness.engine.unlockWithPassword(TEST_PASSWORD);
  return harness;
}

interface Pair {
  shared: string;
  driveDir: string;
  folderA: string;
  folderB: string;
  a: EngineHarness;
  b: EngineHarness;
  itemId: string;
}

async function createLinkedPair(
  name: string,
  files: Record<string, string | Uint8Array>,
  options: { syncPollMsB?: number } = {},
): Promise<Pair> {
  const shared = path.join(tempRoot, name);
  const driveDir = path.join(shared, 'drive');
  const folderA = path.join(shared, 'A', 'shared-folder');
  const folderB = path.join(shared, 'B', 'shared-folder');
  await mkdir(folderA, { recursive: true });
  await mkdir(folderB, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(folderA, ...relative.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  const a = await createEngineHarness({
    rootDir: shared,
    driveDir,
    profileDir: path.join(shared, 'profileA'),
    deviceName: 'PC-A',
    quietMs: 5000,
    syncPollMs: 60_000,
  });
  const item = await a.engine.addItem(folderA, { mode: 'sync' });
  await waitForQueueEmpty(a.engine);
  await a.engine.backupNow();
  await waitForQueueEmpty(a.engine);

  const b = await createSecondComputer(driveDir, path.join(shared, 'profileB'), 'PC-B', {
    syncPollMs: options.syncPollMsB,
  });
  const linkable = b.engine.getLinkableSyncItems();
  expect(linkable.map((entry) => entry.itemId)).toContain(item.id);
  const linked = await b.engine.linkSyncItem(item.id, folderB, { onExisting: 'overwrite' });
  expect(linked.needsDecision).toBe(false);
  await waitForQueueEmpty(b.engine);
  await converge(a, b);
  return { shared, driveDir, folderA, folderB, a, b, itemId: item.id };
}

async function converge(a: EngineHarness, b: EngineHarness, rounds = 4): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await a.engine.pollRemote();
    await b.engine.pollRemote();
    await a.engine.processQueue();
    await b.engine.processQueue();
    await waitForQueueEmpty(a.engine);
    await waitForQueueEmpty(b.engine);
  }
  await a.engine.pollRemote();
  await b.engine.pollRemote();
  await waitForQueueEmpty(a.engine);
  await waitForQueueEmpty(b.engine);
}

async function uploadOfflineEdits(a: EngineHarness, b: EngineHarness): Promise<void> {
  await a.engine.reconcileAll();
  await a.engine.backupNow();
  await b.engine.reconcileAll();
  await b.engine.backupNow();
  expect(a.engine.getRawState().uploadQueue.length).toBeGreaterThan(0);
  expect(b.engine.getRawState().uploadQueue.length).toBeGreaterThan(0);
  a.drive.clearFaults();
  b.drive.clearFaults();
  await a.engine.backupNow();
  await b.engine.backupNow();
  await waitForQueueEmpty(a.engine);
  await waitForQueueEmpty(b.engine);
}

describe('milestone 6: Sync mode, automatic merge, merge view and conflict copies', () => {
  it('links a second computer, syncs changes automatically and polls every configured interval', async () => {
    const pair = await createLinkedPair(
      'basic-link',
      { 'notes.txt': 'baseline notes\n' },
      { syncPollMsB: 80 },
    );
    // The second computer received the baseline file on link.
    expect(await readFile(path.join(pair.folderB, 'notes.txt'), 'utf8')).toBe('baseline notes\n');
    expect(pair.b.engine.getItems().map((item) => item.id)).toContain(pair.itemId);

    // A saves a change; B polls and materialises it without a manual call.
    await writeFile(path.join(pair.folderA, 'notes.txt'), 'changed on PC-A\n');
    await pair.a.engine.reconcileAll();
    await pair.a.engine.backupNow();
    await waitForQueueEmpty(pair.a.engine);
    pair.b.clock.advanceMs(500);
    await waitFor(
      async () => (await readFile(path.join(pair.folderB, 'notes.txt'), 'utf8')) === 'changed on PC-A\n',
      4000,
    );
    expect(pair.b.engine.getConflicts()).toHaveLength(0);
    expect(pair.b.engine.getRawState().lastPollAt).toBeTruthy();
  });

  it('merges offline edits to different lines automatically and keeps both originals in history', async () => {
    const base = 'line 1\nline 2\nline 3\nline 4\n';
    const pair = await createLinkedPair('auto-merge', { 'merge.txt': base });
    const baseVersion = pair.a.engine.getRawState().versions.find((version) => version.itemId === pair.itemId)!;

    pair.a.drive.setFaults({ offline: true });
    pair.b.drive.setFaults({ offline: true });
    await writeFile(path.join(pair.folderA, 'merge.txt'), 'line 1 ours\nline 2\nline 3\nline 4\n');
    await writeFile(path.join(pair.folderB, 'merge.txt'), 'line 1\nline 2\nline 3\nline 4 theirs\n');
    await uploadOfflineEdits(pair.a, pair.b);
    await converge(pair.a, pair.b);

    const expected = 'line 1 ours\nline 2\nline 3\nline 4 theirs\n';
    expect(await readFile(path.join(pair.folderA, 'merge.txt'), 'utf8')).toBe(expected);
    expect(await readFile(path.join(pair.folderB, 'merge.txt'), 'utf8')).toBe(expected);
    expect(pair.a.engine.getConflicts()).toHaveLength(0);
    expect(pair.b.engine.getConflicts()).toHaveLength(0);

    // Both originals are kept and the merge record points at both parents.
    const versionsA = pair.a.engine.getRawState().versions.filter((version) => version.itemId === pair.itemId);
    const merged = versionsA.find((version) => version.kind === 'merge')!;
    expect(merged).toBeTruthy();
    expect(merged.parentVersionIds).toHaveLength(2);
    expect(merged.baseVersionId).toBe(baseVersion.id);
    expect(merged.mergeOf).toHaveLength(2);
    expect(merged.parentVersionIds).not.toContain(baseVersion.id);
    for (const parentId of merged.parentVersionIds) {
      const parent = pair.a.engine.getRawState().versions.find((version) => version.id === parentId)!;
      expect(parent).toBeTruthy();
      expect(parent.kind).toBe('normal');
    }
    const childIds = new Set(versionsA.flatMap((version) => version.parentVersionIds));
    const current = versionsA.filter((version) => !childIds.has(version.id));
    expect(current).toHaveLength(1);
    expect(current[0]!.id).toBe(merged.id);
  });

  it('opens the merge view for same-line edits, keeps each local file untouched, and resolves everywhere', async () => {
    const base = 'config one\nconfig two\nconfig three\n';
    const pair = await createLinkedPair('same-line', { 'config.txt': base });

    pair.a.drive.setFaults({ offline: true });
    pair.b.drive.setFaults({ offline: true });
    await writeFile(path.join(pair.folderA, 'config.txt'), 'config one\nconfig two A\nconfig three\n');
    await writeFile(path.join(pair.folderB, 'config.txt'), 'config one\nconfig two B\nconfig three\n');
    await uploadOfflineEdits(pair.a, pair.b);
    await converge(pair.a, pair.b);

    // No conflict markers are ever written into the real file.
    expect(await readFile(path.join(pair.folderA, 'config.txt'), 'utf8')).toBe(
      'config one\nconfig two A\nconfig three\n',
    );
    expect(await readFile(path.join(pair.folderB, 'config.txt'), 'utf8')).toBe(
      'config one\nconfig two B\nconfig three\n',
    );
    const conflictsA = pair.a.engine.getConflicts();
    const conflictsB = pair.b.engine.getConflicts();
    expect(conflictsA).toHaveLength(1);
    expect(conflictsB).toHaveLength(1);
    expect(conflictsA[0]!.kind).toBe('text');
    expect(conflictsA[0]!.relativePath).toBe('config.txt');
    expect(conflictsA[0]!.otherDeviceName).toBe('PC-B');

    const detail = await pair.a.engine.getConflictDetail(conflictsA[0]!.id);
    expect(detail.ours.text).toBe('config one\nconfig two A\nconfig three\n');
    expect(detail.theirs.text).toBe('config one\nconfig two B\nconfig three\n');
    expect(detail.base?.text).toBe(base);
    expect(detail.canAutoMerge).toBe(false);
    expect(detail.suggestedMerge).toContain('config two A');
    expect(detail.suggestedMerge).toContain('config two B');

    const resolvedText = 'config one\nconfig two merged\nconfig three\n';
    await pair.a.engine.resolveConflict(conflictsA[0]!.id, { choice: 'merge', content: resolvedText });
    await pair.b.engine.pollRemote();
    await pair.a.engine.pollRemote();
    await waitForQueueEmpty(pair.a.engine);
    await waitForQueueEmpty(pair.b.engine);

    expect(await readFile(path.join(pair.folderA, 'config.txt'), 'utf8')).toBe(resolvedText);
    expect(await readFile(path.join(pair.folderB, 'config.txt'), 'utf8')).toBe(resolvedText);
    expect(pair.a.engine.getConflicts()).toHaveLength(0);
    expect(pair.b.engine.getConflicts()).toHaveLength(0);
    const versions = pair.a.engine.getRawState().versions.filter((version) => version.itemId === pair.itemId);
    expect(versions.some((version) => version.kind === 'resolution')).toBe(true);
    expect(versions.filter((version) => version.kind === 'normal')).toHaveLength(3); // base + both edits
    // Original edits remain in history after resolution.
    const current = pair.a.engine.getItemDetail(pair.itemId)!.files[0]!.versions.find((version) => version.isCurrent)!;
    expect(current.size).toBe(Buffer.byteLength(resolvedText));
  });

  it('closes an identical edit conflict automatically', async () => {
    const pair = await createLinkedPair('identical', { 'same.txt': 'one\ntwo\n' });
    pair.a.drive.setFaults({ offline: true });
    pair.b.drive.setFaults({ offline: true });
    await writeFile(path.join(pair.folderA, 'same.txt'), 'one\ntwo\nsame change\n');
    await writeFile(path.join(pair.folderB, 'same.txt'), 'one\ntwo\nsame change\n');
    await uploadOfflineEdits(pair.a, pair.b);
    await converge(pair.a, pair.b);

    expect(await readFile(path.join(pair.folderA, 'same.txt'), 'utf8')).toBe('one\ntwo\nsame change\n');
    expect(await readFile(path.join(pair.folderB, 'same.txt'), 'utf8')).toBe('one\ntwo\nsame change\n');
    expect(pair.a.engine.getConflicts()).toHaveLength(0);
    expect(pair.b.engine.getConflicts()).toHaveLength(0);
    const currentHeads = ['A', 'B'].map((side) => {
      const harness = side === 'A' ? pair.a : pair.b;
      const versions = harness.engine.getRawState().versions.filter((version) => version.itemId === pair.itemId);
      const childIds = new Set(versions.flatMap((version) => version.parentVersionIds));
      return versions.filter((version) => !childIds.has(version.id));
    });
    expect(currentHeads[0]).toHaveLength(1);
    expect(currentHeads[1]).toHaveLength(1);
    expect(currentHeads[0]![0]!.id).toBe(currentHeads[1]![0]!.id);
  });

  it('keeps both copies with the required conflict name for non-text files', async () => {
    const base = Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    const contentA = Uint8Array.from([0x00, 0x09, 0x09, 0x03, 0x04, 0x05]);
    const contentB = Uint8Array.from([0x00, 0x08, 0x08, 0x03, 0x04, 0x05]);
    const pair = await createLinkedPair('binary', { 'budget.bin': base });
    pair.a.drive.setFaults({ offline: true });
    pair.b.drive.setFaults({ offline: true });
    await writeFile(path.join(pair.folderA, 'budget.bin'), contentA);
    await writeFile(path.join(pair.folderB, 'budget.bin'), contentB);
    await uploadOfflineEdits(pair.a, pair.b);
    await converge(pair.a, pair.b);

    const namesA = (await readdir(pair.folderA)).sort();
    const namesB = (await readdir(pair.folderB)).sort();
    expect(namesA).toEqual(namesB);
    expect(namesA).toHaveLength(2);
    expect(namesA).toContain('budget.bin');
    expect(
      namesA.some((name) => /^budget \(conflict from PC-[AB] \d{4}-\d{2}-\d{2}\)\.bin$/.test(name)),
    ).toBe(true);
    const contentsA = await Promise.all(namesA.map((name) => readFile(path.join(pair.folderA, name))));
    const hashesA = contentsA.map((bytes) => hashContent(new Uint8Array(bytes))).sort();
    const expectedHashes = [hashContent(contentA), hashContent(contentB)].sort();
    expect(hashesA).toEqual(expectedHashes);
    const contentsB = await Promise.all(namesB.map((name) => readFile(path.join(pair.folderB, name))));
    expect(contentsB.map((bytes) => hashContent(new Uint8Array(bytes))).sort()).toEqual(expectedHashes);
    expect(pair.a.engine.getConflicts()).toHaveLength(0);
    expect(pair.b.engine.getConflicts()).toHaveLength(0);
    const files = pair.a.engine.getRawState().files.filter((file) => file.itemId === pair.itemId);
    expect(files.map((file) => file.relativePath)).toEqual(expect.arrayContaining(namesA));
  });

  it('treats an edit against a deletion as a conflict, keeps the edited file, and closes it on resolution', async () => {
    const pair = await createLinkedPair('delete-edit', { 'editable.txt': 'baseline\n' });
    pair.a.drive.setFaults({ offline: true });
    pair.b.drive.setFaults({ offline: true });
    await rm(path.join(pair.folderA, 'editable.txt'));
    await writeFile(path.join(pair.folderB, 'editable.txt'), 'edited by PC-B\n');
    await uploadOfflineEdits(pair.a, pair.b);
    await converge(pair.a, pair.b);

    expect(pair.a.engine.getConflicts()).toHaveLength(1);
    expect(pair.b.engine.getConflicts()).toHaveLength(1);
    expect(pair.a.engine.getConflicts()[0]!.kind).toBe('delete-edit');
    // The edited version is kept on both computers while the user is asked.
    expect(await readFile(path.join(pair.folderA, 'editable.txt'), 'utf8')).toBe('edited by PC-B\n');
    expect(await readFile(path.join(pair.folderB, 'editable.txt'), 'utf8')).toBe('edited by PC-B\n');

    const conflict = pair.b.engine.getConflicts()[0]!;
    const detail = await pair.b.engine.getConflictDetail(conflict.id);
    expect(detail.kind).toBe('delete-edit');
    expect(detail.ours.text).toBe('edited by PC-B\n');
    expect(detail.theirs.deleted).toBe(true);

    await pair.b.engine.resolveConflict(conflict.id, { choice: 'ours' }); // keep edited
    await pair.a.engine.pollRemote();
    await pair.b.engine.pollRemote();
    await waitForQueueEmpty(pair.a.engine);
    await waitForQueueEmpty(pair.b.engine);
    expect(pair.a.engine.getConflicts()).toHaveLength(0);
    expect(pair.b.engine.getConflicts()).toHaveLength(0);
    expect(await readFile(path.join(pair.folderA, 'editable.txt'), 'utf8')).toBe('edited by PC-B\n');
    expect(await readFile(path.join(pair.folderB, 'editable.txt'), 'utf8')).toBe('edited by PC-B\n');
  });

  it('compares existing files before linking a second computer and overwrites nothing without asking', async () => {
    const shared = path.join(tempRoot, 'link-ask');
    const driveDir = path.join(shared, 'drive');
    const folderA = path.join(shared, 'A', 'docs');
    await mkdir(folderA, { recursive: true });
    await writeFile(path.join(folderA, 'config.txt'), 'remote version');
    const a = await createEngineHarness({
      rootDir: shared,
      driveDir,
      profileDir: path.join(shared, 'profileA'),
      deviceName: 'PC-A',
      quietMs: 5000,
    });
    const item = await a.engine.addItem(folderA, { mode: 'sync' });
    await waitForQueueEmpty(a.engine);
    await a.engine.backupNow();
    await waitForQueueEmpty(a.engine);

    const b = await createSecondComputer(driveDir, path.join(shared, 'profileB'), 'PC-B');
    const folderB = path.join(shared, 'B', 'docs');
    await mkdir(folderB, { recursive: true });
    await writeFile(path.join(folderB, 'config.txt'), 'local version');

    const plan = await b.engine.planLinkSyncItem(item.id, folderB);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]!.relativePath).toBe('config.txt');
    expect(plan.conflicts[0]!.localHash).toBe(hashContent(new TextEncoder().encode('local version')));
    expect(plan.conflicts[0]!.remoteHash).toBe(hashContent(new TextEncoder().encode('remote version')));

    const asked = await b.engine.linkSyncItem(item.id, folderB);
    expect(asked.needsDecision).toBe(true);
    expect(asked.conflicts).toHaveLength(1);
    expect(asked.item).toBeNull();
    expect(await readFile(path.join(folderB, 'config.txt'), 'utf8')).toBe('local version');
    expect(b.engine.getLinkableSyncItems().some((entry) => entry.itemId === item.id)).toBe(true);

    const linked = await b.engine.linkSyncItem(item.id, folderB, { onExisting: 'overwrite' });
    expect(linked.needsDecision).toBe(false);
    expect(linked.item?.mode).toBe('sync');
    expect(await readFile(path.join(folderB, 'config.txt'), 'utf8')).toBe('remote version');
    expect(b.engine.getLinkableSyncItems().some((entry) => entry.itemId === item.id)).toBe(false);
    await waitForQueueEmpty(b.engine);

    // A third computer choosing "keep both" never loses its local version.
    const c = await createSecondComputer(driveDir, path.join(shared, 'profileC'), 'PC-C');
    const folderC = path.join(shared, 'C', 'docs');
    await mkdir(folderC, { recursive: true });
    await writeFile(path.join(folderC, 'config.txt'), 'local from C');
    const kept = await c.engine.linkSyncItem(item.id, folderC, { onExisting: 'keep_both' });
    expect(kept.needsDecision).toBe(false);
    expect(await readFile(path.join(folderC, 'config.txt'), 'utf8')).toBe('remote version');
    expect(await readFile(path.join(folderC, 'config (local copy 1).txt'), 'utf8')).toBe('local from C');
    await waitForQueueEmpty(c.engine);
  });
});
