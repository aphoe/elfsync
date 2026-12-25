/**
 * Electron utility-process host for the plain TypeScript backup engine.
 * It owns the engine (so hashing/encryption never blocks the window) and talks
 * to the main process through a small checked RPC protocol.
 */
import type { EngineOptions } from '../common/engine/engine';
import { ElfSyncEngine } from '../common/engine/engine';
import { FakeDriveAdapter } from '../common/engine/storage/fake-drive';
import { GoogleDriveAdapter } from '../common/engine/storage/google-drive';
import type { StorageAdapter } from '../common/engine/storage/types';
import { serializeError } from '../common/errors';
import { handleEngineMethod } from './api/engine-methods';
import type { EngineHostConfig, ParentPortLike, RpcMessage } from './types';

const parentPort = (process as unknown as { parentPort: ParentPortLike }).parentPort;

const config = JSON.parse(process.env.ELS_ENGINE_CONFIG ?? '{}') as EngineHostConfig;
const callbackWaiters = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
let callbackId = 0;
let engine: ElfSyncEngine;
let shuttingDown = false;
let snapshotTimer: NodeJS.Timeout | null = null;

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
    const result = await handleEngineMethod(
      {
        engine,
        shutdown: async () => {
          shuttingDown = true;
          await engine.shutdown();
          return { ok: true };
        },
      },
      message.method,
      (message.params ?? {}) as Record<string, unknown>,
    );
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
