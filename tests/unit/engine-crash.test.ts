import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ElfSyncEngine } from '../../packages/engine/src/engine';
import { hashContent } from '../../packages/engine/src/crypto';
import { FakeDriveAdapter } from '../../packages/engine/src/storage/fake-drive';
import {
  FAST_KDF,
  TEST_PASSWORD,
  waitForQueueEmpty,
} from '../helpers/engine-harness';

const WORKER = path.resolve('tests/helpers/crash-worker.ts');
const STAGES = ['after-enqueue', 'after-content-upload', 'after-record-upload', 'after-move'] as const;

let tempRoot: string;

beforeEach(async () => {
  tempRoot = await mkdtemp(path.join(tmpdir(), 'elfsync-crash-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

function runWorker(env: Record<string, string>): Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', WORKER], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (code, signal) => resolve({ code, signal, stderr }));
  });
}

describe('crash safety: kill the engine process at every upload stage', () => {
  it.each(STAGES)('resumes from the queue after a hard kill at %s with no lost change or duplicate version', async (stage) => {
    const caseRoot = path.join(tempRoot, stage);
    const workspace = path.join(caseRoot, 'workspace');
    const driveDir = path.join(caseRoot, 'drive');
    const profileDir = path.join(caseRoot, 'profile');
    await mkdir(workspace, { recursive: true });
    const source = path.join(workspace, 'crash.txt');
    const content = `content surviving ${stage}`;
    await writeFile(source, content);

    const killed = await runWorker({
      ELS_DRIVE_DIR: driveDir,
      ELS_PROFILE_DIR: profileDir,
      ELS_SOURCE_FILE: source,
      ELS_STAGE: stage,
      ELS_DEVICE_NAME: 'CRASH-PC',
      ELS_PASSWORD: TEST_PASSWORD,
    });
    expect(killed.code, killed.stderr).not.toBe(0);

    const drive = new FakeDriveAdapter({ rootDir: driveDir });
    const engine = new ElfSyncEngine({
      profileDir,
      storage: drive,
      deviceName: 'CRASH-PC',
      quietMs: 5000,
      kdfOverrides: FAST_KDF,
      queueTickMs: 15,
      retryBaseMs: 15,
      retryMaxMs: 80,
    });
    await engine.init();
    await engine.unlockWithPassword(TEST_PASSWORD);
    await engine.backupNow();
    await waitForQueueEmpty(engine, 10_000);

    const item = engine.getItems()[0]!;
    expect(item.status).toBe('backed_up');
    const files = engine.getRawState().files.filter((file) => file.itemId === item.id);
    expect(files).toHaveLength(1);
    const versions = engine.getRawState().versions.filter((version) => version.fileId === files[0]!.id);
    expect(versions).toHaveLength(1);
    expect(versions[0]!.contentHash).toBe(hashContent(new TextEncoder().encode(content)));
    expect(versions[0]!.deleted).toBe(false);
    expect(engine.getRawState().uploadQueue).toHaveLength(0);

    // Exactly one readable encrypted content object for the file.
    const objects = await drive.list();
    const contentObjects = objects.filter(
      (object) =>
        object.path.endsWith('/crash.txt.enc') &&
        (object.path.startsWith('files/') || object.path.startsWith('history/') || object.path.startsWith('deleted/')),
    );
    expect(contentObjects).toHaveLength(1);
    expect(await drive.get(contentObjects[0]!.id)).toEqual(
      await drive.get(versions[0]!.storageId!),
    );

    // A fresh restore proves the version is complete and not broken.
    const out = path.join(caseRoot, 'restored.txt');
    const summary = await engine.restore({
      mode: 'download',
      selections: [{ fileId: files[0]!.id }],
      targetDir: path.join(caseRoot, 'restore-out'),
    });
    expect(summary.failed).toHaveLength(0);
    expect(await readFile(summary.restored[0]!.path, 'utf8')).toBe(content);
    void out;
    await engine.shutdown();
  });
});
