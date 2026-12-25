import { app, Menu, nativeImage, Tray } from 'electron';
import { SOURCE_URL } from '../common/engine/constants';
import type { EngineSnapshot } from '../common/engine/types';
import { computeTrayState } from '../common/status';
import { resourcePath, type AppConfig } from './config';

export interface TrayControllerOptions {
  config: AppConfig;
  onShowMainWindow: () => void;
  onEngineCall: (method: string) => void;
  onQuit: () => void;
}

function emptySnapshot(): EngineSnapshot {
  return {
    configured: false,
    unlocked: false,
    vault: null,
    account: { signedIn: false },
    folderName: 'ElfSync',
    device: null,
    items: [],
    conflicts: [],
    linkableSyncItems: [],
    restore: [],
    activity: [],
    settings: {
      startWithWindows: true,
      keepRunningInTray: true,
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
    rootStatus: 'unknown',
    lastBackupAt: null,
    lastPollAt: null,
    sourceUrl: SOURCE_URL,
    version: app.getVersion(),
    platform: `${process.platform}-${process.arch}`,
    vaultKeyPresent: false,
  };
}

export class TrayController {
  private tray: Tray | null = null;
  private trayStatus = '';

  constructor(private readonly options: TrayControllerOptions) {}

  create(initialSnapshot: EngineSnapshot | null): void {
    if (this.tray) return;
    const iconPath = resourcePath('build/tray-idle.png');
    const image = nativeImage.createFromPath(iconPath);
    this.tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
    this.tray.setToolTip('ElfSync');
    this.tray.on('click', () => this.options.onShowMainWindow());
    this.tray.on('double-click', () => this.options.onShowMainWindow());
    this.update(initialSnapshot ?? emptySnapshot());
  }

  update(snapshot: EngineSnapshot): void {
    if (!this.tray) return;
    const state = computeTrayState(snapshot);
    if (this.trayStatus !== state.status) {
      this.trayStatus = state.status;
      const iconPath = resourcePath(`build/tray-${state.status}.png`);
      try {
        this.tray.setImage(nativeImage.createFromPath(iconPath));
      } catch {
        // default icon remains
      }
    }
    this.tray.setToolTip(state.tooltip);
    const unlocked = snapshot.unlocked;
    const paused = snapshot.pausedGlobal;
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: state.label, enabled: false },
        { type: 'separator' },
        { label: 'Open ElfSync', click: () => this.options.onShowMainWindow() },
        {
          label: paused ? 'Resume' : 'Pause',
          enabled: unlocked,
          click: () => {
            this.options.onEngineCall(paused ? 'resume' : 'pause');
          },
        },
        {
          label: 'Back up now',
          enabled: unlocked,
          click: () => {
            this.options.onEngineCall('backupNow');
          },
        },
        { type: 'separator' },
        {
          label: 'Quit ElfSync',
          click: () => this.options.onQuit(),
        },
      ]),
    );
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
