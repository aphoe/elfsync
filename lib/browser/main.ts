import { app, Menu, powerMonitor } from 'electron';
import { autoUpdater } from 'electron-updater';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { EngineSnapshot, NotifyEvent } from '../common/engine/types';
import { registerIpc } from './api';
import { initializeConfig, resourcePath } from './config';
import {
  ExplorerContextMenuController,
  extractBackupPathsFromArgv,
} from './context-menu';
import { EngineBridge } from './engine-bridge';
import { applyLoginItemSetting } from './login-item';
import { AuthService } from './oauth';
import { SecureStore } from './secure-store';
import { TrayController } from './tray';
import { WindowManager } from './window-manager';

const config = initializeConfig();
const secureStore = new SecureStore(path.join(app.getPath('userData'), 'secure'));
const auth = new AuthService(config, secureStore);

function applySnapshot(snapshot: EngineSnapshot): void {
  windows.sendToRenderer({ type: 'snapshot', data: snapshot });
  tray.update(snapshot);
  applyLoginItemSetting(snapshot.settings.startWithWindows, config.testMode);
  contextMenu.apply(snapshot.settings.explorerContextMenu);
  void processPendingBackupPaths(snapshot);
}

function sendNotify(notification: NotifyEvent): void {
  windows.sendToRenderer({ type: 'notify', data: notification });
}

function sendFatalEngineNotice(message: string): void {
  const notification: NotifyEvent = {
    kind: 'root_issue',
    title: 'ElfSync could not start its backup engine',
    body: message,
  };
  windows.sendToRenderer({ type: 'notify', data: notification });
}

const engine = new EngineBridge({
  config,
  auth,
  secureStore,
  onSnapshot: applySnapshot,
  onNotify: sendNotify,
  onFatal: sendFatalEngineNotice,
});

const windows = new WindowManager({ config, getSnapshot: () => engine.snapshot });
const contextMenu = new ExplorerContextMenuController({
  platform: process.platform,
  testMode: config.testMode,
  isPackaged: app.isPackaged,
  execPath: process.execPath,
  appPath: app.getAppPath(),
  iconPath: resourcePath('build/icon.ico'),
});

const pendingBackupPaths: string[] = [];
let processingBackupPaths = false;

function enqueueBackupPaths(paths: string[]): void {
  for (const target of paths) {
    if (target && !pendingBackupPaths.includes(target)) pendingBackupPaths.push(target);
  }
}

async function processPendingBackupPaths(snapshot: EngineSnapshot): Promise<void> {
  if (
    !snapshot.configured ||
    !snapshot.unlocked ||
    processingBackupPaths ||
    pendingBackupPaths.length === 0
  ) {
    return;
  }
  processingBackupPaths = true;
  try {
    while (pendingBackupPaths.length > 0) {
      const target = pendingBackupPaths.shift()!;
      try {
        await engine.call('addItem', { path: target, mode: 'backup' });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Could not add that file or folder.';
        windows.sendToRenderer({
          type: 'notify',
          data: {
            kind: 'context_menu',
            title: 'Could not add that file or folder',
            body: message,
          },
        });
      }
    }
  } finally {
    processingBackupPaths = false;
  }
}

function quitApp(): void {
  windows.setQuitting(true);
  engine.markQuitting();
  app.quit();
}

const tray = new TrayController({
  config,
  onShowMainWindow: () => windows.showMainWindow(),
  onEngineCall: (method) => {
    void engine.call(method).catch(() => undefined);
  },
  onQuit: quitApp,
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  enqueueBackupPaths(extractBackupPathsFromArgv(process.argv));

  app.on('second-instance', (_event, commandLine) => {
    windows.showMainWindow();
    const paths = extractBackupPathsFromArgv(commandLine);
    if (paths.length === 0) return;
    enqueueBackupPaths(paths);
    if (engine.snapshot) {
      void processPendingBackupPaths(engine.snapshot);
    } else {
      void engine.waitUntilReady().then(() => {
        const snapshot = engine.snapshot;
        if (snapshot) return processPendingBackupPaths(snapshot);
      });
    }
  });

  app.whenReady().then(async () => {
    windows.createSplashWindow();
    await mkdir(config.profileDir, { recursive: true }).catch(() => undefined);
    await auth.initialize();
    Menu.setApplicationMenu(null);
    registerIpc({ config, secureStore, auth, engine, windows });
    tray.create(engine.snapshot);
    engine.start();
    void engine.waitUntilReady().then(() => {
      const snapshot = engine.snapshot;
      if (!snapshot) return;
      applyLoginItemSetting(snapshot.settings.startWithWindows, config.testMode);
      contextMenu.apply(snapshot.settings.explorerContextMenu);
    });
    windows.showMainWindow();

    powerMonitor.on('resume', () => {
      void engine.call('reconcileAll').catch(() => undefined);
      void engine.call('pollRemote').catch(() => undefined);
    });

    // Updates are built in but switched off until releases are code-signed.
    if (app.isPackaged && process.env.ELS_ENABLE_UPDATES === '1') {
      try {
        autoUpdater.autoDownload = false;
        autoUpdater.autoInstallOnAppQuit = false;
        void autoUpdater.checkForUpdates().catch(() => undefined);
      } catch {
        // update check failure is never fatal
      }
    }

    app.on('activate', () => {
      windows.showMainWindow();
    });
  });

  app.on('before-quit', () => {
    windows.setQuitting(true);
    engine.markQuitting();
  });

  app.on('window-all-closed', () => {
    if (engine.snapshot?.settings.keepRunningInTray === false) {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    tray.destroy();
    engine.shutdown();
  });
}
