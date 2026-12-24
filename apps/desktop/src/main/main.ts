import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, safeStorage, shell, Tray, utilityProcess, type UtilityProcess } from 'electron';
import { autoUpdater } from 'electron-updater';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LICENSE_NAME, APP_NAME, APP_TAGLINE, SOURCE_URL } from '../../../../packages/engine/src/constants';
import {
  GoogleOAuth,
  GoogleOAuthError,
  type GoogleTokenSet,
  type GoogleTokenStore,
} from '../../../../packages/engine/src/storage/google-oauth';
import type { EngineSnapshot, NotifyEvent } from '../../../../packages/engine/src/types';
import { attachGoogleClientId, resolveGoogleClientConfig } from './google-config';
import type {
  AccountStatus,
  AppBootstrap,
  AppEvent,
  AppInfo,
  AuthStatus,
} from '../shared/api';
import { computeTrayState } from '../shared/status';
import { SPLASH_HEIGHT, SPLASH_WIDTH, buildSplashHtml, resolveSplashMinMs } from './splash';

// ---------------------------------------------------------------------------
// Test / profile paths (set before app ready where needed)
// ---------------------------------------------------------------------------

const TEST_MODE = process.env.ELS_TEST_MODE === '1';
if (process.env.ELS_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.ELS_USER_DATA));
}
if (TEST_MODE) {
  // Keep test notifications from stealing focus on the developer desktop.
  app.setAppUserModelId('com.elfsync.app.test');
} else {
  app.setAppUserModelId('com.elfsync.app');
}

const PROFILE_DIR = process.env.ELS_PROFILE_DIR
  ? path.resolve(process.env.ELS_PROFILE_DIR)
  : path.join(app.getPath('userData'), 'profile');
const FAKE_DRIVE_DIR = process.env.ELS_FAKE_DRIVE_DIR
  ? path.resolve(process.env.ELS_FAKE_DRIVE_DIR)
  : path.join(app.getPath('userData'), 'fake-drive');
const USE_FAKE_DRIVE = TEST_MODE || Boolean(process.env.ELS_FAKE_DRIVE_DIR);
const DEVICE_NAME = process.env.ELS_DEVICE_NAME || os.hostname() || 'Windows PC';
const INITIAL_ROOT_NAME = process.env.ELS_ROOT_NAME || 'ElfSync';
const QUIET_MS = process.env.ELS_QUIET_MS ? Number(process.env.ELS_QUIET_MS) : undefined;
const FAST_KDF = TEST_MODE || process.env.ELS_TEST_KDF_FAST === '1';

function resourcePath(relative: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, relative)
    : path.join(app.getAppPath(), relative);
}

function rendererIndexPath(): string {
  return app.isPackaged
    ? path.join(__dirname, '..', 'dist-renderer', 'index.html')
    : path.join(__dirname, '..', 'dist-renderer', 'index.html');
}

function engineHostPath(): string {
  return path.join(__dirname, 'engine-host.cjs');
}

// ---------------------------------------------------------------------------
// safeStorage-backed secret files (never plaintext)
// ---------------------------------------------------------------------------

type SafeStorageAsync = typeof safeStorage & {
  isAsyncEncryptionAvailable?: () => Promise<boolean>;
  encryptStringAsync?: (plainText: string) => Promise<Buffer>;
  decryptStringAsync?: (encrypted: Buffer) => Promise<{ result: string; shouldReEncrypt?: boolean }>;
};

class SecureStore {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  private filePath(name: string): string {
    return path.join(this.dir, `${name}.bin`);
  }

  private async encrypt(text: string): Promise<string> {
    const storage = safeStorage as SafeStorageAsync;
    try {
      if (storage.isAsyncEncryptionAvailable && storage.encryptStringAsync) {
        if (await storage.isAsyncEncryptionAvailable()) {
          return (await storage.encryptStringAsync(text)).toString('base64');
        }
      }
    } catch {
      // fall back to the synchronous API below
    }
    if (storage.isEncryptionAvailable()) {
      return storage.encryptString(text).toString('base64');
    }
    throw new Error('This computer’s secure storage is not available');
  }

  private async decrypt(encoded: string): Promise<string> {
    const buffer = Buffer.from(encoded, 'base64');
    const storage = safeStorage as SafeStorageAsync;
    try {
      if (storage.isAsyncEncryptionAvailable && storage.decryptStringAsync) {
        if (await storage.isAsyncEncryptionAvailable()) {
          const result = await storage.decryptStringAsync(buffer);
          return result.result;
        }
      }
    } catch {
      // fall through to sync API
    }
    return storage.decryptString(buffer);
  }

  async save(name: string, value: unknown): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const encrypted = await this.encrypt(JSON.stringify(value));
    const target = this.filePath(name);
    const temp = `${target}.tmp`;
    await writeFile(temp, encrypted, { encoding: 'utf8', mode: 0o600 });
    const { rename, rm } = await import('node:fs/promises');
    try {
      await rm(target, { force: true });
      await rename(temp, target);
    } catch {
      await writeFile(target, encrypted, { encoding: 'utf8', mode: 0o600 });
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }

  async load<T>(name: string): Promise<T | null> {
    try {
      const encoded = (await readFile(this.filePath(name), 'utf8')).trim();
      if (!encoded) return null;
      const text = await this.decrypt(encoded);
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  async clear(name: string): Promise<void> {
    const { rm } = await import('node:fs/promises');
    await rm(this.filePath(name), { force: true }).catch(() => undefined);
  }
}

class GoogleTokenFileStore implements GoogleTokenStore {
  constructor(private readonly store: SecureStore) {}
  async load(): Promise<GoogleTokenSet | null> {
    return this.store.load<GoogleTokenSet>('google-tokens');
  }
  async save(tokens: GoogleTokenSet): Promise<void> {
    await this.store.save('google-tokens', tokens);
  }
  async clear(): Promise<void> {
    await this.store.clear('google-tokens');
  }
}

let secureStore: SecureStore;

// ---------------------------------------------------------------------------
// App state
// ---------------------------------------------------------------------------

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let splashShownAt = 0;
let splashCloseTimer: ReturnType<typeof setTimeout> | null = null;
let splashSafetyTimer: ReturnType<typeof setTimeout> | null = null;
let tray: Tray | null = null;
let trayStatus = '';
let engineProcess: UtilityProcess | null = null;
let engineRequestId = 0;
const pendingEngine = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
let engineReadyResolve: (() => void) | null = null;
const engineReadyPromise = new Promise<void>((resolve) => {
  engineReadyResolve = resolve;
});
let autoUnlockPromise: Promise<void> = Promise.resolve();
let lastSnapshot: EngineSnapshot | null = null;
let lastVaultKeyBase64: string | null = null;
let isQuitting = false;
let oauth: GoogleOAuth | null = null;
let oauthClientId: string | undefined;
let googleConfigured = false;
let testSignedIn = false;
let testAccount: AccountStatus = { signedIn: false };
let trayHintShown = false;

function serializeError(error: unknown): { name?: string; message: string; code?: string; kind?: string } {
  if (error && typeof error === 'object') {
    const anyError = error as { name?: string; message?: string; code?: string; kind?: string };
    return {
      ...(anyError.name ? { name: anyError.name } : {}),
      message: anyError.message ?? String(error),
      ...(anyError.code ? { code: anyError.code } : {}),
      ...(anyError.kind ? { kind: anyError.kind } : {}),
    };
  }
  return { message: String(error) };
}

function sendToRenderer(event: AppEvent): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send('elfsync:event', event);
  } catch {
    // renderer is navigating/closed
  }
}

function applySnapshot(snapshot: EngineSnapshot): void {
  lastSnapshot = snapshot;
  sendToRenderer({ type: 'snapshot', data: snapshot });
  updateTray(snapshot);
  applyLoginItemSetting(snapshot.settings.startWithWindows);
}

function applyLoginItemSetting(enabled: boolean): void {
  if (TEST_MODE) return;
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath });
    } else {
      app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: [app.getAppPath()] });
    }
  } catch {
    // Setting login items can fail in locked-down environments; never crash the app.
  }
}

async function maybeStoreVaultKey(keyBase64: string | null): Promise<void> {
  const settings = lastSnapshot?.settings;
  if (!keyBase64) return;
  lastVaultKeyBase64 = keyBase64;
  if (!settings?.rememberPassword || settings.askPasswordOnStart) {
    await secureStore.clear('vault-key').catch(() => undefined);
    return;
  }
  try {
    await secureStore.save('vault-key', { key: keyBase64 });
  } catch {
    // If safeStorage is unavailable, continue without remembering the key.
  }
}

// ---------------------------------------------------------------------------
// Google OAuth (main process owns sign-in and safeStorage)
// ---------------------------------------------------------------------------

async function setupGoogleOAuth(): Promise<void> {
  if (USE_FAKE_DRIVE) return;
  const client = await resolveGoogleClientConfig({
    envPath: process.env.ELS_GOOGLE_CLIENT_JSON,
    envClientId: process.env.ELS_GOOGLE_CLIENT_ID,
    userDataDir: app.getPath('userData'),
    bundledDir: __dirname,
    resourcesDir: app.isPackaged ? process.resourcesPath : undefined,
    cwd: process.cwd(),
    execDir: path.dirname(app.getPath('exe')),
  });
  if (!client) {
    oauthClientId = undefined;
    googleConfigured = false;
    return;
  }
  try {
    oauthClientId = client.clientId;
    oauth = new GoogleOAuth({
      client,
      tokenStore: new GoogleTokenFileStore(secureStore),
      openExternal: async (url) => {
        await shell.openExternal(url);
      },
      // Chromium's network stack honours Windows proxy settings, so the token
      // exchange is not slower than the browser sign-in that just completed.
      fetchImpl: (input, init) => net.fetch(input as string, init),
    });
    googleConfigured = true;
  } catch {
    googleConfigured = false;
  }
}

async function getAuthStatus(): Promise<AuthStatus> {
  if (USE_FAKE_DRIVE) {
    return {
      configured: true,
      signedIn: testSignedIn,
      account: testAccount,
      testMode: true,
    };
  }
  if (!googleConfigured || !oauth) {
    return {
      configured: false,
      signedIn: false,
      account: { signedIn: false },
      testMode: false,
    };
  }
  const session = await oauth.getSession();
  const account: AccountStatus = session
    ? {
        signedIn: true,
        ...(session.email ? { email: session.email } : {}),
        ...(session.name ? { name: session.name } : {}),
      }
    : { signedIn: false };
  return {
    configured: true,
    signedIn: Boolean(session),
    account,
    testMode: false,
  };
}

// ---------------------------------------------------------------------------
// Engine utility process RPC
// ---------------------------------------------------------------------------

function spawnEngine(): void {
  const engineConfig = {
    profileDir: PROFILE_DIR,
    drive: USE_FAKE_DRIVE
      ? { kind: 'fake' as const, dir: FAKE_DRIVE_DIR, rootName: INITIAL_ROOT_NAME }
      : {
          kind: 'google' as const,
          rootName: INITIAL_ROOT_NAME,
          ...(oauthClientId ? { clientId: oauthClientId } : {}),
        },
    deviceName: DEVICE_NAME,
    ...(process.env.ELS_DEVICE_ID ? { deviceId: process.env.ELS_DEVICE_ID } : {}),
    ...(QUIET_MS ? { quietMs: QUIET_MS } : {}),
    kdfFast: FAST_KDF,
    autoStartTimers: true,
  };
  engineProcess = utilityProcess.fork(engineHostPath(), [], {
    env: { ...process.env, ELS_ENGINE_CONFIG: JSON.stringify(engineConfig) },
    stdio: 'pipe',
  });
  engineProcess.on('message', (message: unknown) => {
    void handleEngineMessage(message);
  });
  engineProcess.on('exit', () => {
    if (!isQuitting) {
      for (const { reject } of pendingEngine.values()) {
        reject(new Error('The backup engine stopped unexpectedly'));
      }
      pendingEngine.clear();
    }
  });
  engineProcess.stderr?.on('data', (chunk: Buffer) => {
    // Engine logs never include keys or file contents; surface only in dev.
    if (!app.isPackaged && process.env.ELS_DEBUG === '1') {
      process.stderr.write(`[engine] ${String(chunk)}`);
    }
  });
}

async function handleEngineMessage(raw: unknown): Promise<void> {
  if (!raw || typeof raw !== 'object') return;
  const message = raw as {
    channel?: string;
    type?: string;
    id?: number;
    name?: string;
    data?: unknown;
    result?: unknown;
    error?: unknown;
    method?: string;
    params?: unknown;
  };
  if (message.channel !== 'elfsync-rpc') return;

  if (message.type === 'response') {
    const waiter = pendingEngine.get(message.id ?? -1);
    if (!waiter) return;
    pendingEngine.delete(message.id!);
    if (message.error) {
      const payload = message.error as { message?: string; code?: string; kind?: string; name?: string };
      const error = new Error(payload.message ?? 'Engine request failed') as Error & {
        code?: string;
        kind?: string;
      };
      if (payload.code) error.code = payload.code;
      if (payload.kind) error.kind = payload.kind;
      waiter.reject(error);
    } else {
      waiter.resolve(message.result);
    }
    return;
  }

  if (message.type === 'event') {
    if (message.name === 'ready') {
      const data = message.data as { snapshot?: EngineSnapshot } | undefined;
      if (data?.snapshot) lastSnapshot = data.snapshot;
      engineReadyResolve?.();
      engineReadyResolve = null;
      autoUnlockPromise = attemptAutoUnlock();
      return;
    }
    if (message.name === 'snapshot') {
      applySnapshot(message.data as EngineSnapshot);
      return;
    }
    if (message.name === 'notify') {
      const notification = message.data as NotifyEvent;
      sendToRenderer({ type: 'notify', data: notification });
      showOsNotification(notification);
      return;
    }
    if (message.name === 'fatal') {
      const error = message.data as { message?: string };
      sendToRenderer({
        type: 'notify',
        data: {
          kind: 'root_issue',
          title: 'ElfSync could not start its backup engine',
          body: error?.message ?? 'Restart ElfSync and try again.',
        },
      });
    }
    return;
  }

  if (message.type === 'callback') {
    try {
      let result: unknown;
      if (message.method === 'google.getAccessToken') {
        if (!oauth) {
          throw new GoogleOAuthError('not_configured', 'Google Drive connection is not available in this build');
        }
        result = await oauth.getAccessToken();
      } else if (message.method === 'google.forceRefresh') {
        if (!oauth) {
          throw new GoogleOAuthError('not_configured', 'Google Drive connection is not available in this build');
        }
        result = await oauth.forceRefresh();
      } else {
        throw new Error(`Unknown main callback: ${message.method}`);
      }
      engineProcess?.postMessage({
        channel: 'elfsync-rpc',
        type: 'callback-response',
        id: message.id,
        result,
      });
    } catch (error) {
      engineProcess?.postMessage({
        channel: 'elfsync-rpc',
        type: 'callback-response',
        id: message.id,
        error: serializeError(error),
      });
    }
  }
}

function callEngineRaw<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!engineProcess) return Promise.reject(new Error('Engine process is not running'));
  const id = ++engineRequestId;
  return new Promise<T>((resolve, reject) => {
    pendingEngine.set(id, { resolve: resolve as (value: unknown) => void, reject });
    engineProcess!.postMessage({
      channel: 'elfsync-rpc',
      type: 'request',
      id,
      method,
      params,
    });
  });
}

async function callEngine<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const result = (await callEngineRaw(method, params)) as Record<string, unknown> | null;
  let keyBase64: string | null = null;
  if (result && typeof result === 'object' && 'vaultKeyBase64' in result) {
    const value = (result as { vaultKeyBase64?: unknown }).vaultKeyBase64;
    if (typeof value === 'string') keyBase64 = value;
    delete (result as { vaultKeyBase64?: unknown }).vaultKeyBase64;
  }
  if (result && typeof result === 'object' && 'snapshot' in result) {
    const snapshot = (result as { snapshot?: EngineSnapshot }).snapshot;
    if (snapshot) applySnapshot(snapshot);
  }
  if (keyBase64) await maybeStoreVaultKey(keyBase64);
  return result as T;
}

async function attemptAutoUnlock(): Promise<void> {
  try {
    const snapshot = lastSnapshot;
    if (!snapshot || !snapshot.configured || snapshot.unlocked) return;
    if (!snapshot.settings.rememberPassword || snapshot.settings.askPasswordOnStart) return;
    const stored = await secureStore.load<{ key?: string }>('vault-key');
    if (!stored?.key) return;
    await callEngine('unlockWithStoredKey', { keyBase64: stored.key });
    lastVaultKeyBase64 = stored.key;
  } catch {
    await secureStore.clear('vault-key').catch(() => undefined);
  }
}

const ENGINE_METHODS = new Set([
  'init',
  'getSnapshot',
  'setupNewVault',
  'loadVaultFromRemote',
  'unlockWithPassword',
  'unlockWithRecoveryKey',
  'unlockWithStoredKey',
  'lock',
  'verifyPassword',
  'changePassword',
  'replaceVaultKey',
  'getVaultKeyBase64',
  'addItem',
  'stopProtecting',
  'setItemMode',
  'setIgnoreRules',
  'previewIgnoreRules',
  'pause',
  'resume',
  'pauseItem',
  'resumeItem',
  'backupNow',
  'reconcileAll',
  'pollRemote',
  'restoreRootFromTrash',
  'rebuildFromLocal',
  'getItemDetail',
  'getRestoreBrowse',
  'getConflictDetail',
  'resolveConflict',
  'restore',
  'restoreVersion',
  'previewVersion',
  'planRestoreRoots',
  'updateSettings',
  'planLinkSyncItem',
  'linkSyncItem',
  'checkMonthlyRestoreCheck',
  'getVaultDocument',
]);

// ---------------------------------------------------------------------------
// Test dialog queue and file helpers
// ---------------------------------------------------------------------------

async function popTestDialogPath(): Promise<string | null> {
  const queueFile = process.env.ELS_TEST_DIALOG_QUEUE;
  if (!queueFile) return null;
  try {
    const parsed = JSON.parse(await readFile(queueFile, 'utf8')) as string[];
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const next = parsed.shift()!;
    await writeFile(queueFile, JSON.stringify(parsed), 'utf8');
    return next;
  } catch {
    return null;
  }
}

function isInsideProtectedFolder(targetPath: string): boolean {
  if (!lastSnapshot) return false;
  const target = path.resolve(targetPath).toLowerCase();
  for (const item of lastSnapshot.items) {
    const itemPath = path.resolve(item.path);
    const root = (item.type === 'folder' ? itemPath : path.dirname(itemPath)).toLowerCase();
    if (target === root || target.startsWith(`${root}${path.sep}`)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Tray and notifications
// ---------------------------------------------------------------------------

function updateTray(snapshot: EngineSnapshot): void {
  if (!tray) return;
  const state = computeTrayState(snapshot);
  if (trayStatus !== state.status) {
    trayStatus = state.status;
    const iconPath = resourcePath(`build/tray-${state.status}.png`);
    try {
      tray.setImage(nativeImage.createFromPath(iconPath));
    } catch {
      // default icon remains
    }
  }
  tray.setToolTip(state.tooltip);
  const unlocked = snapshot.unlocked;
  const paused = snapshot.pausedGlobal;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: state.label, enabled: false },
      { type: 'separator' },
      { label: 'Open ElfSync', click: () => showMainWindow() },
      {
        label: paused ? 'Resume' : 'Pause',
        enabled: unlocked,
        click: () => {
          void (paused ? callEngine('resume') : callEngine('pause')).catch(() => undefined);
        },
      },
      {
        label: 'Back up now',
        enabled: unlocked,
        click: () => {
          void callEngine('backupNow').catch(() => undefined);
        },
      },
      { type: 'separator' },
      {
        label: 'Quit ElfSync',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function createTray(): void {
  if (tray) return;
  const iconPath = resourcePath('build/tray-idle.png');
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image);
  tray.setToolTip('ElfSync');
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
  updateTray(
    lastSnapshot ?? {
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
    },
  );
}

function showOsNotification(notification: NotifyEvent): void {
  if (TEST_MODE) return;
  if (!Notification.isSupported()) return;
  try {
    const icon = nativeImage.createFromPath(resourcePath('build/icon.png'));
    new Notification({
      title: notification.title,
      body: notification.body,
      icon: icon.isEmpty() ? undefined : icon,
    }).show();
  } catch {
    // OS notification failures never interrupt backups.
  }
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function clearSplashTimers(): void {
  if (splashCloseTimer) {
    clearTimeout(splashCloseTimer);
    splashCloseTimer = null;
  }
  if (splashSafetyTimer) {
    clearTimeout(splashSafetyTimer);
    splashSafetyTimer = null;
  }
}

function closeSplash(): void {
  clearSplashTimers();
  const splash = splashWindow;
  splashWindow = null;
  if (splash && !splash.isDestroyed()) {
    splash.destroy();
  }
}

function createSplashWindow(): void {
  if (splashWindow || mainWindow) return;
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
      if (!splash.isDestroyed() && splashWindow === splash) splash.show();
    });
    splash.on('closed', () => {
      if (splashWindow === splash) splashWindow = null;
    });
    splashWindow = splash;
    splashShownAt = Date.now();
    const html = buildSplashHtml({ appName: APP_NAME, tagline: APP_TAGLINE, logoDataUrl });
    void splash
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch(() => undefined);
    splashSafetyTimer = setTimeout(() => {
      splashSafetyTimer = null;
      if (splashWindow === splash) {
        closeSplash();
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
        }
      }
    }, 20_000);
  } catch {
    splashWindow = null;
  }
}

function showMainAfterSplash(): void {
  closeSplash();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

function revealMainWindow(): void {
  if (!splashWindow || splashWindow.isDestroyed()) {
    showMainAfterSplash();
    return;
  }
  const elapsed = Date.now() - splashShownAt;
  const minimum = resolveSplashMinMs(process.env);
  const remaining = Math.max(0, minimum - elapsed);
  if (remaining === 0) {
    showMainAfterSplash();
    return;
  }
  if (splashCloseTimer) clearTimeout(splashCloseTimer);
  splashCloseTimer = setTimeout(() => {
    splashCloseTimer = null;
    showMainAfterSplash();
  }, remaining);
}

function showMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    closeSplash();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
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
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => {
    revealMainWindow();
  });
  mainWindow.webContents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
    if (isMainFrame) showMainAfterSplash();
  });
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    if (TEST_MODE && process.env.ELS_TEST_KEEP_TRAY !== '1') return;
    const keepTray = lastSnapshot?.settings.keepRunningInTray !== false;
    if (keepTray) {
      event.preventDefault();
      mainWindow?.hide();
      if (!trayHintShown && !TEST_MODE) {
        trayHintShown = true;
        showOsNotification({
          kind: 'info' as NotifyEvent['kind'],
          title: 'ElfSync is still running',
          body: 'Your files are still being watched from the system tray.',
        });
      }
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    closeSplash();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(SOURCE_URL)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? '';
    if (url !== current) {
      event.preventDefault();
    }
  });
  void mainWindow.loadFile(rendererIndexPath());
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

async function handleMainMethod(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'app.getBootstrap': {
      await engineReadyPromise;
      await autoUnlockPromise;
      if (!lastSnapshot) {
        lastSnapshot = (await callEngineRaw<EngineSnapshot>('getSnapshot')) ?? lastSnapshot;
      }
      const auth = await getAuthStatus();
      if (auth.signedIn && lastSnapshot && !lastSnapshot.account.signedIn) {
        await callEngine('setAccount', { account: auth.account }).catch(() => undefined);
      }
      const appInfo: AppInfo = {
        name: APP_NAME,
        version: app.getVersion(),
        license: LICENSE_NAME,
        sourceUrl: SOURCE_URL,
        tagline: APP_TAGLINE,
      };
      const bootstrap: AppBootstrap = {
        snapshot: lastSnapshot!,
        auth,
        googleConfigured: USE_FAKE_DRIVE ? true : googleConfigured,
        testMode: TEST_MODE,
        appInfo,
        homeInfo: { homeDir: app.getPath('home'), username: os.userInfo().username },
      };
      return bootstrap;
    }
    case 'auth.status':
      return getAuthStatus();
    case 'auth.signIn': {
      if (USE_FAKE_DRIVE) {
        testSignedIn = true;
        testAccount = { signedIn: true, name: 'Test Account', email: 'test@example.invalid' };
        await callEngine('setAccount', { account: testAccount }).catch(() => undefined);
        return getAuthStatus();
      }
      if (!oauth) {
        throw new Error(
          'Google Drive connection is not available in this build. See README.md → Google setup if you built ElfSync yourself.',
        );
      }
      const tokens = await oauth.signIn();
      const account: AccountStatus = {
        signedIn: true,
        ...(tokens.email ? { email: tokens.email } : {}),
        ...(tokens.name ? { name: tokens.name } : {}),
      };
      await callEngine('setAccount', { account }).catch(() => undefined);
      return getAuthStatus();
    }
    case 'auth.signOut': {
      if (USE_FAKE_DRIVE) {
        testSignedIn = false;
        testAccount = { signedIn: false };
      } else if (oauth) {
        await oauth.signOut();
      }
      await callEngine('setAccount', { account: { signedIn: false } }).catch(() => undefined);
      return getAuthStatus();
    }
    case 'dialog.choosePaths': {
      const kind = params.kind === 'folder' ? 'folder' : 'file';
      if (TEST_MODE || USE_FAKE_DRIVE) {
        const queued = await popTestDialogPath();
        if (queued) return { paths: [queued] };
      }
      const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> =
        kind === 'folder' ? ['openDirectory'] : ['openFile'];
      if (params.multiple === true) properties.push('multiSelections');
      const options: Electron.OpenDialogOptions = {
        title: kind === 'folder' ? 'Choose a folder to protect' : 'Choose a file to protect',
        properties,
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      return { paths: result.canceled ? [] : result.filePaths };
    }
    case 'dialog.saveRecoveryKey': {
      const text = String(params.text ?? '');
      const suggestedName = String(params.suggestedName ?? 'ElfSync-recovery-key.txt');
      let target: string | null = null;
      if (TEST_MODE || USE_FAKE_DRIVE) {
        target = path.join(PROFILE_DIR, suggestedName);
      } else {
        const options: Electron.SaveDialogOptions = {
          title: 'Save your recovery key',
          defaultPath: suggestedName,
          filters: [{ name: 'Text file', extensions: ['txt'] }],
        };
        const result = mainWindow
          ? await dialog.showSaveDialog(mainWindow, options)
          : await dialog.showSaveDialog(options);
        if (result.canceled || !result.filePath) return { saved: false };
        target = result.filePath;
      }
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text, { encoding: 'utf8', mode: 0o600 });
      return { saved: true, path: target, inProtectedFolder: isInsideProtectedFolder(target) };
    }
    case 'dialog.printRecoveryKey': {
      const text = String(params.text ?? '');
      if (TEST_MODE || USE_FAKE_DRIVE) return { printed: true, test: true };
      const escaped = text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br/>');
      const printWindow = new BrowserWindow({
        width: 720,
        height: 820,
        title: 'Print ElfSync recovery key',
        parent: mainWindow ?? undefined,
        autoHideMenuBar: true,
      });
      printWindow.setMenuBarVisibility(false);
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>ElfSync recovery key</title>
        <style>body{font-family:'Segoe UI',sans-serif;color:#112F36;padding:48px;line-height:1.6}
        h1{color:#1C7573} .key{font-family:Consolas,monospace;font-size:20px;background:#EFF9F8;border:1px solid #70DDCD;padding:20px;border-radius:5px;letter-spacing:1px}
        .warn{background:#FFF6E5;border-left:4px solid #D98B00;padding:12px 16px;margin-top:20px}</style></head>
        <body><h1>ElfSync recovery key</h1><p>Keep this page somewhere safe, outside your protected folders and outside your Google Drive backup.</p>
        <div class="key">${escaped}</div>
        <div class="warn">Anyone with this key can unlock your backup. ElfSync cannot reset your password. If you lose both your password and this key, your backup is permanently unreadable.</div>
        </body></html>`;
      await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      printWindow.webContents.print({ silent: false }, () => undefined);
      return { printed: true };
    }
    case 'app.getHomeInfo':
      return { homeDir: app.getPath('home'), username: os.userInfo().username };
    case 'app.openExternal': {
      const url = String(params.url ?? '');
      const allowed = url === SOURCE_URL || url.startsWith(`${SOURCE_URL}/`);
      if (!allowed) throw new Error('That link is not allowed');
      await shell.openExternal(url);
      return { opened: true };
    }
    case 'app.showItemInFolder':
      if (typeof params.path === 'string') shell.showItemInFolder(params.path);
      return { ok: true };
    default:
      throw new Error(`Blocked or unknown method: ${method}`);
  }
}

function registerIpc(): void {
  ipcMain.handle('elfsync:invoke', async (_event, method: unknown, params: unknown) => {
    try {
      if (typeof method !== 'string') throw new Error('Invalid method');
      const payload =
        params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
      let result: unknown;
      if (method.startsWith('app.') && method !== 'app.openExternal') {
        result = await handleMainMethod(method, payload);
      } else if (
        method.startsWith('auth.') ||
        method.startsWith('dialog.') ||
        method === 'app.openExternal'
      ) {
        result = await handleMainMethod(method, payload);
      } else if (ENGINE_METHODS.has(method)) {
        result = await callEngine(method, attachGoogleClientId(method, payload, oauthClientId));
        if (method === 'updateSettings') {
          const snapshot = lastSnapshot;
          if (snapshot) {
            if (!snapshot.settings.rememberPassword || snapshot.settings.askPasswordOnStart) {
              await secureStore.clear('vault-key').catch(() => undefined);
            } else if (lastVaultKeyBase64) {
              await maybeStoreVaultKey(lastVaultKeyBase64);
            }
            applyLoginItemSetting(snapshot.settings.startWithWindows);
          }
        }
      } else {
        throw new Error(`Blocked or unknown method: ${method}`);
      }
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: serializeError(error) };
    }
  });
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    createSplashWindow();
    secureStore = new SecureStore(path.join(app.getPath('userData'), 'secure'));
    await mkdir(PROFILE_DIR, { recursive: true }).catch(() => undefined);
    await setupGoogleOAuth();
    Menu.setApplicationMenu(null);
    registerIpc();
    createTray();
    spawnEngine();
    showMainWindow();

    powerMonitor.on('resume', () => {
      void callEngine('reconcileAll').catch(() => undefined);
      void callEngine('pollRemote').catch(() => undefined);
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
      showMainWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('window-all-closed', () => {
    if (lastSnapshot?.settings.keepRunningInTray === false) {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    tray?.destroy();
    tray = null;
    try {
      engineProcess?.kill();
    } catch {
      // already gone
    }
  });
}
