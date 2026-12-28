import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TEST_PASSWORD,
  cleanupRoots,
  createEngineHarness,
  waitForQueueEmpty,
} from '../helpers/engine-harness';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-concurrency-'));
});

afterEach(async () => {
  await cleanupRoots();
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 });
});

describe('engine background operation races', () => {
  it('waits for an in-flight reconcile before running a fresh pass', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'serial.txt');
    await writeFile(source, 'first');

    let block = false;
    let enteredResolve!: () => void;
    let releaseResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });

    const harness = await createEngineHarness({
      quietMs: 40,
      autoStartTimers: false,
      testHooks: {
        beforeReadFile: async () => {
          if (!block) return;
          block = false;
          enteredResolve();
          await gate;
        },
      },
    });
    try {
      const item = await harness.engine.addItem(source);
      await waitForQueueEmpty(harness.engine);

      await writeFile(source, 'second');
      block = true;
      const first = harness.engine.reconcileAll();
      await entered;

      let secondFinished = false;
      const second = harness.engine.reconcileAll().then(() => {
        secondFinished = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(secondFinished).toBe(false);

      releaseResolve();
      await Promise.all([first, second]);
      await harness.engine.processQueue();
      await waitForQueueEmpty(harness.engine);

      const detail = harness.engine.getItemDetail(item.id)!;
      const current = detail.files[0]!.versions.find((version) => version.isCurrent)!;
      expect((await harness.engine.previewVersion(current.id)).text).toBe('second');
    } finally {
      releaseResolve();
      await harness.cleanup();
    }
  });

  it('does not let a background reconcile delete baseline files while linking a sync item', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    const folderA = path.join(tempRoot, 'A', 'shared-folder');
    const folderB = path.join(tempRoot, 'B', 'shared-folder');
    await mkdir(workspace, { recursive: true });
    await mkdir(folderA, { recursive: true });
    await mkdir(folderB, { recursive: true });
    await writeFile(path.join(folderA, 'notes.txt'), 'baseline notes\n');

    const driveDir = path.join(tempRoot, 'drive');
    const a = await createEngineHarness({
      rootDir: tempRoot,
      driveDir,
      profileDir: path.join(tempRoot, 'profileA'),
      deviceName: 'PC-A',
      quietMs: 5000,
      autoStartTimers: false,
    });
    try {
      const item = await a.engine.addItem(folderA, { mode: 'sync' });
      await waitForQueueEmpty(a.engine);

      const b = await createEngineHarness({
        rootDir: path.join(tempRoot, 'B'),
        driveDir,
        profileDir: path.join(tempRoot, 'profileB'),
        deviceName: 'PC-B',
        quietMs: 5000,
        autoStartTimers: false,
        setup: false,
      });
      try {
        await b.engine.loadVaultFromRemote();
        await b.engine.unlockWithPassword(TEST_PASSWORD);

        const originalGet = b.drive.get.bind(b.drive);
        let firstGet = true;
        let getEnteredResolve!: () => void;
        let releaseGetResolve!: () => void;
        const getEntered = new Promise<void>((resolve) => {
          getEnteredResolve = resolve;
        });
        const getGate = new Promise<void>((resolve) => {
          releaseGetResolve = resolve;
        });
        b.drive.get = async (id: string) => {
          if (firstGet) {
            firstGet = false;
            getEnteredResolve();
            await getGate;
          }
          return originalGet(id);
        };

        const linkPromise = b.engine.linkSyncItem(item.id, folderB, {
          onExisting: 'overwrite',
        });
        await getEntered;
        await b.engine.reconcileAll();
        releaseGetResolve();
        await linkPromise;
        await waitForQueueEmpty(b.engine);
        await b.engine.pollRemote();

        expect(await readFile(path.join(folderB, 'notes.txt'), 'utf8')).toBe('baseline notes\n');
        expect(b.engine.getConflicts()).toHaveLength(0);
      } finally {
        await b.cleanup();
      }
    } finally {
      await a.cleanup();
    }
  });
});
