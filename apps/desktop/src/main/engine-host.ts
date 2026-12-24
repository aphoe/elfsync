/**
 * Electron utility-process host for the plain TypeScript backup engine.
 * It owns the engine (so hashing/encryption never blocks the window) and talks
 * to the main process through a small checked RPC protocol.
 */
import { ElfSyncEngine, type EngineOptions } from '../../../../packages/engine/src/engine';
import { FakeDriveAdapter } from '../../../../packages/engine/src/storage/fake-drive';
import { GoogleDriveAdapter } from '../../../../packages/engine/src/storage/google-drive';
import type { StorageAdapter } from '../../../../packages/engine/src/storage/types';

interface ParentPortLike {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const parentPort = (process as unknown as { parentPort: ParentPortLike }).parentPort;

interface EngineHostConfig {
  profileDir: string;
  drive:
    | { kind: 'fake'; dir: string; rootName: string }
    | { kind: 'google'; rootName: string; clientId?: string };
  deviceName: string;
  deviceId?: string;
  quietMs?: number;
  kdfFast?: boolean;
  autoStartTimers?: boolean;
}

type RpcMessage =
  | { channel: 'elfsync-rpc'; type: 'request'; id: number; method: string; params?: unknown }
  | { channel: 'elfsync-rpc'; type: 'callback-response'; id: number; result?: unknown; error?: unknown };

const config = JSON.parse(process.env.ELS_ENGINE_CONFIG ?? '{}') as EngineHostConfig;
const callbackWaiters = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
let callbackId = 0;
let engine: ElfSyncEngine;
let shuttingDown = false;
let snapshotTimer: NodeJS.Timeout | null = null;

function serializeError(error: unknown): Record<string, unknown> {
  if (error && typeof error === 'object') {
    const anyError = error as { name?: string; message?: string; code?: string; kind?: string };
    return {
      name: anyError.name ?? 'Error',
      message: anyError.message ?? String(error),
      ...(anyError.code ? { code: anyError.code } : {}),
      ...(anyError.kind ? { kind: anyError.kind } : {}),
    };
  }
  return { name: 'Error', message: String(error) };
}

function callMain(method: string, params?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = ++callbackId;
    callbackWaiters.set(id, { resolve, reject });
    parentPort.postMessage({
      channel: 'elfsync-rpc',
      type: 'callback',
      id,
      method,
      params,
    });
  });
}

function sendEvent(name: string, data: unknown): void {
  if (shuttingDown) return;
  parentPort.postMessage({ channel: 'elfsync-rpc', type: 'event', name, data });
}

function scheduleSnapshot(): void {
  if (shuttingDown || snapshotTimer) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    if (shuttingDown) return;
    try {
      sendEvent('snapshot', engine.getSnapshot());
    } catch {
      // engine may be shutting down
    }
  }, 25);
}

async function createStorage(): Promise<StorageAdapter> {
  if (config.drive.kind === 'fake') {
    const testPutDelayMs =
      process.env.ELS_TEST_MODE === '1' ? Number(process.env.ELS_TEST_PUT_DELAY_MS ?? '') : NaN;
    return new FakeDriveAdapter({
      rootDir: config.drive.dir,
      rootName: config.drive.rootName,
      ...(Number.isFinite(testPutDelayMs) && testPutDelayMs > 0
        ? { putDelayMs: testPutDelayMs }
        : {}),
    });
  }
  return new GoogleDriveAdapter({
    rootName: config.drive.rootName,
    clientId: config.drive.clientId,
    tokenProvider: {
      getAccessToken: async () => String(await callMain('google.getAccessToken')),
      forceRefresh: async () => String(await callMain('google.forceRefresh')),
    },
  });
}

async function createEngine(): Promise<ElfSyncEngine> {
  const storage = await createStorage();
  const options: EngineOptions = {
    profileDir: config.profileDir,
    storage,
    deviceId: config.deviceId,
    deviceName: config.deviceName,
    rootName: config.drive.rootName,
    quietMs: config.quietMs,
    kdfOverrides: config.kdfFast ? { opsLimit: 1, memLimitBytes: 16 * 1024 * 1024 } : undefined,
    autoStartTimers: config.autoStartTimers ?? true,
    retryBaseMs: config.kdfFast ? 60 : 1000,
    retryMaxMs: config.kdfFast ? 400 : 60_000,
    queueTickMs: config.kdfFast ? 30 : 150,
  };
  const instance = new ElfSyncEngine(options);
  instance.on('state', scheduleSnapshot);
  instance.on('notify', (event) => sendEvent('notify', event));
  await instance.init();
  return instance;
}

async function handleMethod(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  switch (method) {
    case 'init':
      return { snapshot: engine.getSnapshot() };
    case 'getSnapshot':
      return engine.getSnapshot();
    case 'setupNewVault': {
      const created = await engine.setupNewVault({
        password: String(params.password),
        clientId: typeof params.clientId === 'string' ? params.clientId : undefined,
        destination: params.destination === 'fake-drive' ? 'fake-drive' : undefined,
        account: params.account as { email?: string; name?: string } | undefined,
        rootName: typeof params.rootName === 'string' ? params.rootName : undefined,
      });
      return {
        ...created,
        vaultKeyBase64: engine.getVaultKeyBase64ForMain(),
        snapshot: engine.getSnapshot(),
      };
    }
    case 'loadVaultFromRemote':
      return engine.loadVaultFromRemote();
    case 'unlockWithPassword':
      await engine.unlockWithPassword(String(params.password));
      return { vaultKeyBase64: engine.getVaultKeyBase64ForMain(), snapshot: engine.getSnapshot() };
    case 'unlockWithRecoveryKey':
      await engine.unlockWithRecoveryKey(String(params.recoveryKey));
      return { vaultKeyBase64: engine.getVaultKeyBase64ForMain(), snapshot: engine.getSnapshot() };
    case 'unlockWithStoredKey':
      await engine.unlockWithStoredKey(String(params.keyBase64));
      return { snapshot: engine.getSnapshot() };
    case 'lock':
      await engine.lock();
      return { snapshot: engine.getSnapshot() };
    case 'verifyPassword':
      return engine.verifyPassword(String(params.password));
    case 'changePassword': {
      const document = await engine.changePassword(String(params.newPassword));
      return { document, snapshot: engine.getSnapshot() };
    }
    case 'replaceVaultKey': {
      const result = await engine.replaceVaultKey(String(params.newPassword));
      return {
        ...result,
        vaultKeyBase64: engine.getVaultKeyBase64ForMain(),
        snapshot: engine.getSnapshot(),
      };
    }
    case 'getVaultKeyBase64':
      return engine.getVaultKeyBase64ForMain();
    case 'setAccount':
      await engine.setAccount(params.account as { signedIn: boolean; email?: string; name?: string });
      return { snapshot: engine.getSnapshot() };
    case 'addItem': {
      const item = await engine.addItem(String(params.path), {
        mode: params.mode === 'sync' ? 'sync' : params.mode === 'backup' ? 'backup' : undefined,
        ignoreRules: Array.isArray(params.ignoreRules) ? params.ignoreRules.map(String) : undefined,
        name: typeof params.name === 'string' ? params.name : undefined,
      });
      return { item, snapshot: engine.getSnapshot() };
    }
    case 'stopProtecting':
      await engine.stopProtecting(String(params.itemId), {
        keepBackup: params.keepBackup !== false,
      });
      return { snapshot: engine.getSnapshot() };
    case 'setItemMode':
      await engine.setItemMode(String(params.itemId), params.mode === 'sync' ? 'sync' : 'backup');
      return { snapshot: engine.getSnapshot() };
    case 'setIgnoreRules':
      await engine.setIgnoreRules(
        String(params.itemId),
        Array.isArray(params.rules) ? params.rules.map(String) : [],
      );
      return { snapshot: engine.getSnapshot() };
    case 'previewIgnoreRules':
      return engine.previewIgnoreRules(
        String(params.itemId),
        Array.isArray(params.rules) ? params.rules.map(String) : undefined,
      );
    case 'pause':
      engine.pause();
      return { snapshot: engine.getSnapshot() };
    case 'resume':
      engine.resume();
      return { snapshot: engine.getSnapshot() };
    case 'pauseItem':
      await engine.pauseItem(String(params.itemId), String(params.reason ?? 'paused'));
      return { snapshot: engine.getSnapshot() };
    case 'resumeItem':
      await engine.resumeItem(String(params.itemId));
      return { snapshot: engine.getSnapshot() };
    case 'backupNow':
      await engine.backupNow();
      return { snapshot: engine.getSnapshot() };
    case 'reconcileAll':
      await engine.reconcileAll();
      return { snapshot: engine.getSnapshot() };
    case 'pollRemote':
      await engine.pollRemote();
      return { snapshot: engine.getSnapshot() };
    case 'restoreRootFromTrash':
      await engine.restoreRootFromTrash();
      return { snapshot: engine.getSnapshot() };
    case 'rebuildFromLocal':
      await engine.rebuildFromLocal();
      return { snapshot: engine.getSnapshot() };
    case 'getItemDetail':
      return engine.getItemDetail(String(params.itemId));
    case 'getRestoreBrowse':
      return engine.browseBackup();
    case 'getConflictDetail':
      return engine.getConflictDetail(String(params.conflictId));
    case 'resolveConflict':
      await engine.resolveConflict(String(params.conflictId), params.resolution as never);
      return { snapshot: engine.getSnapshot() };
    case 'restore':
      return engine.restore(params as never);
    case 'restoreVersion':
      return engine.restoreVersionToLocal(String(params.versionId));
    case 'previewVersion':
      return engine.previewVersion(String(params.versionId));
    case 'planRestoreRoots': {
      const roots = Array.isArray(params.originalRoots) ? params.originalRoots.map(String) : [];
      return engine.planRestoreRoots(roots, String(params.homeDir ?? ''), String(params.username ?? ''));
    }
    case 'updateSettings':
      return {
        settings: await engine.updateSettings(params as never),
        snapshot: engine.getSnapshot(),
      };
    case 'planLinkSyncItem':
      return engine.planLinkSyncItem(String(params.itemId), String(params.localPath));
    case 'linkSyncItem': {
      const result = await engine.linkSyncItem(String(params.itemId), String(params.localPath), {
        onExisting: params.onExisting as never,
      });
      return { ...result, snapshot: engine.getSnapshot() };
    }
    case 'checkMonthlyRestoreCheck':
      return engine.checkMonthlyRestoreCheck();
    case 'getVaultDocument':
      return engine.getVaultDocument();
    case 'shutdown':
      shuttingDown = true;
      await engine.shutdown();
      return { ok: true };
    default:
      throw new Error(`Unknown engine method: ${method}`);
  }
}

async function handleParentMessage(message: RpcMessage): Promise<void> {
  if (!message || message.channel !== 'elfsync-rpc') return;
  if (message.type === 'callback-response') {
    const waiter = callbackWaiters.get(message.id);
    if (!waiter) return;
    callbackWaiters.delete(message.id);
    if (message.error) {
      const error = message.error as { message?: string; code?: string; name?: string };
      const err = new Error(error.message ?? 'Main process callback failed');
      if (error.code) (err as Error & { code?: string }).code = error.code;
      waiter.reject(err);
    } else {
      waiter.resolve(message.result);
    }
    return;
  }
  if (message.type !== 'request') return;
  try {
    const result = await handleMethod(message.method, (message.params ?? {}) as Record<string, unknown>);
    parentPort.postMessage({
      channel: 'elfsync-rpc',
      type: 'response',
      id: message.id,
      result,
    });
  } catch (error) {
    parentPort.postMessage({
      channel: 'elfsync-rpc',
      type: 'response',
      id: message.id,
      error: serializeError(error),
    });
  }
}

async function main(): Promise<void> {
  engine = await createEngine();
  parentPort.on('message', (event) => {
    void handleParentMessage(event.data as RpcMessage);
  });
  parentPort.postMessage({
    channel: 'elfsync-rpc',
    type: 'event',
    name: 'ready',
    data: { snapshot: engine.getSnapshot() },
  });
}

void main().catch((error) => {
  parentPort?.postMessage({
    channel: 'elfsync-rpc',
    type: 'event',
    name: 'fatal',
    data: serializeError(error),
  });
  process.exitCode = 1;
});
