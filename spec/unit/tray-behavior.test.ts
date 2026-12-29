import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TRAY_LOADER_FRAME_COUNT,
  TRAY_LOADER_INTERVAL_MS,
  TrayModel,
} from '../../lib/browser/tray-model';
import type { EngineSnapshot, ItemView } from '../../lib/common/engine/types';

function item(status: ItemView['status']): ItemView {
  return {
    id: 'item-1',
    type: 'folder',
    name: 'docs',
    path: 'C:\\Docs',
    mode: 'backup',
    status,
    lastBackupAt: null,
    fileCount: 1,
    paused: status === 'paused',
    conflictCount: status === 'conflict' ? 1 : 0,
    ignoreRules: [],
    remoteBase: 'OFFICE-PC/C/Docs',
    ownerDeviceId: 'dev-1',
    active: true,
    createdAt: '2026-12-23T12:00:00.000Z',
  };
}

function snapshot(overrides: Partial<EngineSnapshot> = {}): EngineSnapshot {
  return {
    configured: true,
    unlocked: true,
    vault: { vaultId: 'v1', destination: 'fake-drive', createdAt: '2026-12-23T12:00:00.000Z' },
    account: { signedIn: true },
    folderName: 'ElfSync',
    device: null,
    items: [item('backed_up')],
    conflicts: [],
    linkableSyncItems: [],
    restore: [],
    activity: [],
    settings: {
      startWithWindows: true,
      keepRunningInTray: true,
      explorerContextMenu: true,
      rememberPassword: true,
      askPasswordOnStart: false,
      maxFileSizeBytes: 10 * 1024 * 1024,
      maxFileSizeLimitBytes: 100 * 1024 * 1024,
      versionsToKeep: 10,
      keepDeletedDays: 90,
      notifyAfterHours: 24,
      syncPollSeconds: 15,
      quietSeconds: 2,
      versionGroupMinutes: 10,
      massDamageWindowMinutes: 5,
      massDamageMinFiles: 50,
      massDamageRatio: 0.3,
      reconcileMinutes: 60,
      orphanCleanupDays: 7,
      monthlyRestoreCheck: false,
    },
    pausedGlobal: false,
    queueCount: 0,
    processingFiles: [],
    issues: { rootIssue: null, authLost: false, destinationFull: false, diskFull: false },
    rootStatus: 'ok',
    lastBackupAt: '2026-12-23T12:00:00.000Z',
    lastPollAt: null,
    sourceUrl: 'https://github.com/aphoe/elfsync',
    version: '1.0.0',
    platform: 'win32-x64',
    vaultKeyPresent: true,
    ...overrides,
  };
}

describe('tray loader and completion behaviour', () => {
  it('animates a unique ElfSync loader while backup or sync is active and returns to idle after', () => {
    expect(TRAY_LOADER_FRAME_COUNT).toBeGreaterThan(1);
    expect(TRAY_LOADER_INTERVAL_MS).toBeGreaterThan(0);

    const model = new TrayModel();
    const working = model.update(snapshot({ queueCount: 2 }));
    expect(working.status).toBe('working');
    expect(working.animated).toBe(true);
    expect(working.iconFile).toBe('build/tray-loader-0.png');

    const seen = new Set([path.basename(working.iconFile)]);
    for (let step = 1; step <= TRAY_LOADER_FRAME_COUNT; step += 1) {
      seen.add(path.basename(model.advanceFrame()));
    }
    expect(seen.size).toBe(TRAY_LOADER_FRAME_COUNT);
    for (let frame = 0; frame < TRAY_LOADER_FRAME_COUNT; frame += 1) {
      expect(seen.has(`tray-loader-${frame}.png`)).toBe(true);
    }

    const done = model.update(
      snapshot({ queueCount: 0, lastBackupAt: '2026-12-23T12:05:00.000Z' }),
    );
    expect(done.status).toBe('idle');
    expect(done.animated).toBe(false);
    expect(done.iconFile).toBe('build/tray-idle.png');
    expect(model.advanceFrame()).toBe('build/tray-idle.png');
  });

  it('ships distinct ElfSync loader frame images built from the app icon palette', async () => {
    const idle = await readFile(path.resolve('build/tray-idle.png'));
    const hashes = new Set<string>();
    for (let frame = 0; frame < TRAY_LOADER_FRAME_COUNT; frame += 1) {
      const bytes = await readFile(path.resolve(`build/tray-loader-${frame}.png`));
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(bytes.readUInt32BE(16)).toBe(32);
      expect(bytes.readUInt32BE(20)).toBe(32);
      expect(bytes.equals(idle)).toBe(false);
      hashes.add(createHash('sha256').update(bytes).digest('hex'));
    }
    expect(hashes.size).toBe(TRAY_LOADER_FRAME_COUNT);
  });

  it('shows one ElfSync balloon when a backup batch finishes and never for other updates', () => {
    const model = new TrayModel();
    expect(model.update(snapshot()).balloon).toBeUndefined();

    const started = model.update(
      snapshot({ queueCount: 1, items: [item('uploading')] }),
    );
    expect(started.status).toBe('working');
    expect(started.balloon).toBeUndefined();

    const finished = snapshot({
      queueCount: 0,
      items: [item('backed_up')],
      lastBackupAt: '2026-12-23T12:05:00.000Z',
    });
    const completed = model.update(finished);
    expect(completed.balloon).toEqual({
      title: 'ElfSync',
      content: 'Backup complete — all changes are safely backed up.',
    });

    expect(model.update(finished).balloon).toBeUndefined();
    expect(model.update({ ...finished, queueCount: 1 }).balloon).toBeUndefined();
    expect(
      model.update({
        ...finished,
        lastBackupAt: '2026-12-23T12:10:00.000Z',
      }).balloon,
    ).toEqual({
      title: 'ElfSync',
      content: 'Backup complete — all changes are safely backed up.',
    });
  });

  it('does not show a balloon when the backup time did not change', () => {
    const model = new TrayModel();
    const idle = snapshot();
    model.update(idle);
    expect(model.update(snapshot({ queueCount: 1 })).balloon).toBeUndefined();
    expect(model.update(snapshot()).balloon).toBeUndefined();
  });
});
