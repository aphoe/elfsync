import { BrowserWindow, nativeImage, shell } from 'electron';
import path from 'node:path';
import type { AppEvent } from '../common/api';
import { APP_NAME, APP_TAGLINE, SOURCE_URL } from '../common/engine/constants';
import type { EngineSnapshot, NotifyEvent } from '../common/engine/types';
import { rendererIndexPath, resourcePath, type AppConfig } from './config';
import { showOsNotification } from './notifications';
import { SPLASH_HEIGHT, SPLASH_WIDTH, buildSplashHtml, resolveSplashMinMs } from './splash';

export interface WindowManagerOptions {
  config: AppConfig;
  getSnapshot: () => EngineSnapshot | null;
}

export class WindowManager {
  private mainWindow: BrowserWindow | null = null;
  private splashWindow: BrowserWindow | null = null;
  private splashShownAt = 0;
  private splashCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private splashSafetyTimer: ReturnType<typeof setTimeout> | null = null;
  private trayHintShown = false;
  private quitting = false;

  constructor(private readonly options: WindowManagerOptions) {}

  setQuitting(value: boolean): void {
    this.quitting = value;
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow;
  }

  sendToRenderer(event: AppEvent): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    try {
      this.mainWindow.webContents.send('elfsync:event', event);
    } catch {
      // renderer is navigating/closed
    }
  }

  private clearSplashTimers(): void {
    if (this.splashCloseTimer) {
      clearTimeout(this.splashCloseTimer);
      this.splashCloseTimer = null;
    }
    if (this.splashSafetyTimer) {
      clearTimeout(this.splashSafetyTimer);
      this.splashSafetyTimer = null;
    }
  }

  closeSplash(): void {
    this.clearSplashTimers();
    const splash = this.splashWindow;
    this.splashWindow = null;
    if (splash && !splash.isDestroyed()) {
      splash.destroy();
    }
  }

  createSplashWindow(): void {
    if (this.splashWindow || this.mainWindow) return;
    try {
      const logo = nativeImage.createFromPath(resourcePath('assets/images/favicon.png'));
      const logoDataUrl = logo.isEmpty() ? '' : logo.toDataURL();
      const splash = new BrowserWindow({
        width: SPLASH_WIDTH,
        height: SPLASH_HEIGHT,
        useContentSize: true,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        movable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        center: true,
        backgroundColor: '#EFF9F8',
        title: APP_NAME,
        icon: resourcePath('build/icon.ico'),
        webPreferences: {
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          spellcheck: false,
          webSecurity: true,
          devTools: false,
        },
      });
      splash.setMenuBarVisibility(false);
      splash.once('ready-to-show', () => {
        if (!splash.isDestroyed() && this.splashWindow === splash) splash.show();
      });
      splash.on('closed', () => {
        if (this.splashWindow === splash) this.splashWindow = null;
      });
      this.splashWindow = splash;
      this.splashShownAt = Date.now();
      const html = buildSplashHtml({ appName: APP_NAME, tagline: APP_TAGLINE, logoDataUrl });
      void splash
        .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
        .catch(() => undefined);
      this.splashSafetyTimer = setTimeout(() => {
        this.splashSafetyTimer = null;
        if (this.splashWindow === splash) {
          this.closeSplash();
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            if (this.mainWindow.isMinimized()) this.mainWindow.restore();
            this.mainWindow.show();
          }
        }
      }, 20_000);
    } catch {
      this.splashWindow = null;
    }
  }

  private showMainAfterSplash(): void {
    this.closeSplash();
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      if (this.mainWindow.isMinimized()) this.mainWindow.restore();
      this.mainWindow.show();
      this.mainWindow.focus();
    }
  }

  private revealMainWindow(): void {
    if (!this.splashWindow || this.splashWindow.isDestroyed()) {
      this.showMainAfterSplash();
      return;
    }
    const elapsed = Date.now() - this.splashShownAt;
    const minimum = resolveSplashMinMs(process.env);
    const remaining = Math.max(0, minimum - elapsed);
    if (remaining === 0) {
      this.showMainAfterSplash();
      return;
    }
    if (this.splashCloseTimer) clearTimeout(this.splashCloseTimer);
    this.splashCloseTimer = setTimeout(() => {
      this.splashCloseTimer = null;
      this.showMainAfterSplash();
    }, remaining);
  }

  showMainWindow(): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.closeSplash();
      if (this.mainWindow.isMinimized()) this.mainWindow.restore();
      this.mainWindow.show();
      this.mainWindow.focus();
      return;
    }
    const window = new BrowserWindow({
      width: 1360,
      height: 880,
      minWidth: 1040,
      minHeight: 700,
      show: false,
      backgroundColor: '#EFF9F8',
      title: 'ElfSync',
      icon: resourcePath('build/icon.ico'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        webSecurity: true,
      },
    });
    this.mainWindow = window;
    window.setMenuBarVisibility(false);
    window.once('ready-to-show', () => {
      this.revealMainWindow();
    });
    window.webContents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame) this.showMainAfterSplash();
    });
    window.on('close', (event) => {
      if (this.quitting) return;
      if (this.options.config.testMode && process.env.ELS_TEST_KEEP_TRAY !== '1') return;
      const keepTray = this.options.getSnapshot()?.settings.keepRunningInTray !== false;
      if (keepTray) {
        event.preventDefault();
        window.hide();
        if (!this.trayHintShown && !this.options.config.testMode) {
          this.trayHintShown = true;
          const notification: NotifyEvent = {
            kind: 'info' as NotifyEvent['kind'],
            title: 'ElfSync is still running',
            body: 'Your files are still being watched from the system tray.',
          };
          showOsNotification(notification, this.options.config.testMode);
        }
      }
    });
    window.on('closed', () => {
      if (this.mainWindow === window) this.mainWindow = null;
      this.closeSplash();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith(SOURCE_URL)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (event, url) => {
      const current = window.webContents.getURL();
      if (url !== current) {
        event.preventDefault();
      }
    });
    void window.loadFile(rendererIndexPath());
  }
}
