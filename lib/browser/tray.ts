import { app, Menu, nativeImage, Tray, type NativeImage } from 'electron';
import { SOURCE_URL } from '../common/engine/constants';
import type { EngineSnapshot } from '../common/engine/types';
import { resourcePath, type AppConfig } from './config';
import {
  TRAY_LOADER_INTERVAL_MS,
  TrayModel,
  type TrayBalloon,
  type TrayUpdate,
} from './tray-model';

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
  private readonly model = new TrayModel();
  private readonly iconCache = new Map<string, NativeImage>();
  private trayIconFile = '';
  private loaderTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: TrayControllerOptions) {}

  private loadIcon(file: string): NativeImage {
    const cached = this.iconCache.get(file);
    if (cached) return cached;
    let image = nativeImage.createFromPath(resourcePath(file));
    if (image.isEmpty()) {
      image = nativeImage.createFromPath(resourcePath('build/tray-idle.png'));
    }
    this.iconCache.set(file, image);
    return image;
  }

  private setTrayIcon(file: string): void {
    if (!this.tray || this.trayIconFile === file) return;
    this.trayIconFile = file;
    try {
      this.tray.setImage(this.loadIcon(file));
    } catch {
      // default icon remains
    }
  }

  private startLoader(): void {
    if (this.loaderTimer) return;
    this.loaderTimer = setInterval(() => {
      this.setTrayIcon(this.model.advanceFrame());
    }, TRAY_LOADER_INTERVAL_MS);
  }

  private stopLoader(): void {
    if (!this.loaderTimer) return;
    clearInterval(this.loaderTimer);
    this.loaderTimer = null;
  }

  private showBalloon(balloon: TrayBalloon): void {
    if (this.options.config.testMode || process.platform !== 'win32') return;
    const tray = this.tray;
    if (!tray || typeof tray.displayBalloon !== 'function') return;
    try {
      tray.displayBalloon({
        title: balloon.title,
        content: balloon.content,
        iconType: 'info',
        noSound: false,
        respectQuietTime: true,
      });
    } catch {
      // Balloon failures never interrupt backups.
    }
  }

  create(initialSnapshot: EngineSnapshot | null): void {
    if (this.tray) return;
    const image = this.loadIcon('build/tray-idle.png');
    this.tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
    this.tray.setToolTip('ElfSync');
    this.tray.on('click', () => this.options.onShowMainWindow());
    this.tray.on('double-click', () => this.options.onShowMainWindow());
    this.update(initialSnapshot ?? emptySnapshot());
  }

  update(snapshot: EngineSnapshot): void {
    if (!this.tray) return;
    const next: TrayUpdate = this.model.update(snapshot);
    this.setTrayIcon(next.iconFile);
    if (next.animated) this.startLoader();
    else this.stopLoader();
    if (next.balloon) this.showBalloon(next.balloon);
    this.tray.setToolTip(next.tooltip);
    const unlocked = snapshot.unlocked;
    const paused = snapshot.pausedGlobal;
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: next.label, enabled: false },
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
    this.stopLoader();
    this.tray?.destroy();
    this.tray = null;
  }
}
