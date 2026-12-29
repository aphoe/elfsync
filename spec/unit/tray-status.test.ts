import { describe, expect, it } from 'vitest';
import { computeTrayState } from '../../lib/common/status';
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

describe('tray icon state', () => {
  it('shows idle when everything is backed up', () => {
    expect(computeTrayState(snapshot()).status).toBe('idle');
  });

  it('shows working while the queue or an upload is active', () => {
    expect(computeTrayState(snapshot({ queueCount: 2 })).status).toBe('working');
    expect(computeTrayState(snapshot({ items: [item('uploading')] })).status).toBe('working');
    expect(computeTrayState(snapshot({ items: [item('waiting_for_connection')] })).status).toBe('working');
    expect(
      computeTrayState(
        snapshot({
          processingFiles: [
            {
              itemId: 'item-1',
              itemName: 'docs',
              relativePath: 'notes.txt',
              progress: 0.5,
              stage: 'queued',
              waiting: false,
              deleting: false,
            },
          ],
        }),
      ).status,
    ).toBe('working');
  });

  it('shows paused for a paused item, global pause, disk full or root issue', () => {
    expect(computeTrayState(snapshot({ pausedGlobal: true })).status).toBe('paused');
    expect(computeTrayState(snapshot({ items: [item('paused')] })).status).toBe('paused');
    expect(
      computeTrayState(snapshot({ issues: { rootIssue: null, authLost: false, destinationFull: false, diskFull: true } })).status,
    ).toBe('paused');
    expect(
      computeTrayState(snapshot({ issues: { rootIssue: 'trashed', authLost: false, destinationFull: false, diskFull: false } })).status,
    ).toBe('paused');
  });

  it('shows attention for conflicts, lost access, full destination and item errors', () => {
    expect(computeTrayState(snapshot({ items: [item('conflict')] })).status).toBe('attention');
    expect(
      computeTrayState(snapshot({ issues: { rootIssue: null, authLost: true, destinationFull: false, diskFull: false } })).status,
    ).toBe('attention');
    expect(
      computeTrayState(snapshot({ issues: { rootIssue: null, authLost: false, destinationFull: true, diskFull: false } })).status,
    ).toBe('attention');
    expect(computeTrayState(snapshot({ items: [item('error')] })).status).toBe('attention');
  });

  it('shows idle before setup and while locked', () => {
    expect(computeTrayState(null).status).toBe('idle');
    expect(computeTrayState(snapshot({ configured: false })).status).toBe('idle');
    expect(computeTrayState(snapshot({ unlocked: false })).status).toBe('idle');
  });
});
