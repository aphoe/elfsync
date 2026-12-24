import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupRoots,
  createEngineHarness,
  waitFor,
  waitForQueueEmpty,
  type EngineHarness,
} from '../helpers/engine-harness';

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-progress-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
  await cleanupRoots();
});

describe('per-file processing progress', () => {
  it('reports each file with stage progress while it is being uploaded', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'report.txt');
    await writeFile(source, 'progress payload');

    const snapshots = new Map<string, ReturnType<EngineHarness['engine']['getSnapshot']>['processingFiles']>();
    const harness = await createEngineHarness({
      quietMs: 20,
      testHooks: {
        onStage: async (stage) => {
          snapshots.set(stage, harness.engine.getSnapshot().processingFiles);
        },
      },
    });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);

    expect(snapshots.get('after-enqueue')).toEqual([
      expect.objectContaining({
        relativePath: 'report.txt',
        stage: 'queued',
        progress: 0.15,
        waiting: false,
        deleting: false,
      }),
    ]);
    expect(snapshots.get('after-content-upload')).toEqual([
      expect.objectContaining({ relativePath: 'report.txt', stage: 'uploaded', progress: 0.65 }),
    ]);
    expect(snapshots.get('after-record-upload')).toEqual([
      expect.objectContaining({ relativePath: 'report.txt', stage: 'saving', progress: 0.9 }),
    ]);
    expect(snapshots.get('after-move')).toEqual([]);
    expect(harness.engine.getSnapshot().processingFiles).toEqual([]);
    await harness.cleanup();
  });

  it('marks a queued file as waiting for connection while offline', async () => {
    const workspace = path.join(tempRoot, 'workspace');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'offline-edit.txt');
    await writeFile(source, 'online version');
    const harness = await createEngineHarness({ quietMs: 20 });
    await harness.engine.addItem(source);
    await waitForQueueEmpty(harness.engine);

    harness.drive.setFaults({ offline: true });
    await writeFile(source, 'offline version');
    await harness.engine.reconcileAll();
    await harness.engine.backupNow();
    await waitFor(() =>
      harness.engine.getSnapshot().processingFiles.some((file) => file.waiting),
    );
    expect(harness.engine.getSnapshot().processingFiles).toEqual([
      expect.objectContaining({
        relativePath: 'offline-edit.txt',
        stage: 'queued',
        progress: 0.15,
        waiting: true,
      }),
    ]);
    await harness.cleanup();
  });
});
