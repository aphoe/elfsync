import { app, utilityProcess, type UtilityProcess } from 'electron';
import type { EngineSnapshot, NotifyEvent } from '../common/engine/types';
import { engineHostPath, type AppConfig } from './config';
import { serializeError } from '../common/errors';
import { applyLoginItemSetting } from './login-item';
import type { AuthService } from './oauth';
import type { SecureStore } from './secure-store';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface EngineBridgeOptions {
  config: AppConfig;
  auth: AuthService;
  secureStore: SecureStore;
  onSnapshot: (snapshot: EngineSnapshot) => void;
  onNotify: (notification: NotifyEvent) => void;
  onFatal: (message: string) => void;
}

/**
 * Main-process RPC client and lifetime owner for the utility-process engine.
 */
export class EngineBridge {
  private process: UtilityProcess | null = null;
  private requestId = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly readyPromise: Promise<void>;
  private resolveReady: (() => void) | null = null;
  private autoUnlockPromise: Promise<void> = Promise.resolve();
  private lastSnapshot: EngineSnapshot | null = null;
  private lastVaultKeyBase64: string | null = null;
  private quitting = false;

  constructor(private readonly options: EngineBridgeOptions) {
    this.readyPromise = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });
  }

  get snapshot(): EngineSnapshot | null {
    return this.lastSnapshot;
  }

  markQuitting(): void {
    this.quitting = true;
  }

  start(): void {
    const { config, auth } = this.options;
    const engineConfig = {
      profileDir: config.profileDir,
      drive: config.useFakeDrive
        ? { kind: 'fake' as const, dir: config.fakeDriveDir, rootName: config.initialRootName }
        : {
            kind: 'google' as const,
            rootName: config.initialRootName,
            ...(auth.oauthClientId ? { clientId: auth.oauthClientId } : {}),
          },
      deviceName: config.deviceName,
      ...(process.env.ELS_DEVICE_ID ? { deviceId: process.env.ELS_DEVICE_ID } : {}),
      ...(config.quietMs ? { quietMs: config.quietMs } : {}),
      kdfFast: config.fastKdf,
      autoStartTimers: true,
    };
    this.process = utilityProcess.fork(engineHostPath(), [], {
      env: { ...process.env, ELS_ENGINE_CONFIG: JSON.stringify(engineConfig) },
      stdio: 'pipe',
    });
    this.process.on('message', (message: unknown) => {
      void this.handleMessage(message);
    });
    this.process.on('exit', () => {
      this.process = null;
      if (!this.quitting) {
        for (const { reject } of this.pending.values()) {
          reject(new Error('The backup engine stopped unexpectedly'));
        }
        this.pending.clear();
      }
    });
    this.process.stderr?.on('data', (chunk: Buffer) => {
      // Engine logs never include keys or file contents; surface only in dev.
      if (!app.isPackaged && process.env.ELS_DEBUG === '1') {
        process.stderr.write(`[engine] ${String(chunk)}`);
      }
    });
  }

  shutdown(): void {
    this.quitting = true;
    try {
      this.process?.kill();
    } catch {
      // already gone
    }
  }

  private async handleMessage(raw: unknown): Promise<void> {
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
      const waiter = this.pending.get(message.id ?? -1);
      if (!waiter) return;
      this.pending.delete(message.id!);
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
        if (data?.snapshot) this.lastSnapshot = data.snapshot;
        this.resolveReady?.();
        this.resolveReady = null;
        this.autoUnlockPromise = this.attemptAutoUnlock();
        return;
      }
      if (message.name === 'snapshot') {
        this.applySnapshot(message.data as EngineSnapshot);
        return;
      }
      if (message.name === 'notify') {
        this.options.onNotify(message.data as NotifyEvent);
        return;
      }
      if (message.name === 'fatal') {
        const error = message.data as { message?: string };
        this.options.onFatal(error?.message ?? 'Restart ElfSync and try again.');
      }
      return;
    }

    if (message.type === 'callback') {
      try {
        let result: unknown;
        if (message.method === 'google.getAccessToken') {
          result = await this.options.auth.getAccessToken();
        } else if (message.method === 'google.forceRefresh') {
          result = await this.options.auth.forceRefresh();
        } else {
          throw new Error(`Unknown main callback: ${message.method}`);
        }
        this.postToEngine({
          channel: 'elfsync-rpc',
          type: 'callback-response',
          id: message.id,
          result,
        });
      } catch (error) {
        this.postToEngine({
          channel: 'elfsync-rpc',
          type: 'callback-response',
          id: message.id,
          error: serializeError(error),
        });
      }
    }
  }

  private postToEngine(message: unknown): void {
    try {
      this.process?.postMessage(message);
    } catch {
      // engine may already have exited
    }
  }

  private applySnapshot(snapshot: EngineSnapshot): void {
    this.lastSnapshot = snapshot;
    this.options.onSnapshot(snapshot);
  }

  private maybeStoreVaultKey(keyBase64: string | null): Promise<void> {
    const settings = this.lastSnapshot?.settings;
    if (!keyBase64) return Promise.resolve();
    this.lastVaultKeyBase64 = keyBase64;
    if (!settings?.rememberPassword || settings.askPasswordOnStart) {
      return this.options.secureStore.clear('vault-key').catch(() => undefined);
    }
    return this.options.secureStore.save('vault-key', { key: keyBase64 }).catch(() => undefined);
  }

  private async attemptAutoUnlock(): Promise<void> {
    try {
      const snapshot = this.lastSnapshot;
      if (!snapshot || !snapshot.configured || snapshot.unlocked) return;
      if (!snapshot.settings.rememberPassword || snapshot.settings.askPasswordOnStart) return;
      const stored = await this.options.secureStore.load<{ key?: string }>('vault-key');
      if (!stored?.key) return;
      await this.call('unlockWithStoredKey', { keyBase64: stored.key });
      this.lastVaultKeyBase64 = stored.key;
    } catch {
      await this.options.secureStore.clear('vault-key').catch(() => undefined);
    }
  }

  async waitUntilReady(): Promise<void> {
    await this.readyPromise;
    await this.autoUnlockPromise;
  }

  async ensureSnapshot(): Promise<EngineSnapshot | null> {
    if (!this.lastSnapshot) {
      this.lastSnapshot = (await this.callRaw<EngineSnapshot>('getSnapshot')) ?? this.lastSnapshot;
    }
    return this.lastSnapshot;
  }

  callRaw<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.process) return Promise.reject(new Error('Engine process is not running'));
    const id = ++this.requestId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.process!.postMessage({
        channel: 'elfsync-rpc',
        type: 'request',
        id,
        method,
        params,
      });
    });
  }

  async call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const result = (await this.callRaw(method, params)) as Record<string, unknown> | null;
    let keyBase64: string | null = null;
    if (result && typeof result === 'object' && 'vaultKeyBase64' in result) {
      const value = (result as { vaultKeyBase64?: unknown }).vaultKeyBase64;
      if (typeof value === 'string') keyBase64 = value;
      delete (result as { vaultKeyBase64?: unknown }).vaultKeyBase64;
    }
    if (result && typeof result === 'object' && 'snapshot' in result) {
      const snapshot = (result as { snapshot?: EngineSnapshot }).snapshot;
      if (snapshot) this.applySnapshot(snapshot);
    }
    if (keyBase64) await this.maybeStoreVaultKey(keyBase64);
    return result as T;
  }

  async applySettingsChange(): Promise<void> {
    const snapshot = this.lastSnapshot;
    if (!snapshot) return;
    if (!snapshot.settings.rememberPassword || snapshot.settings.askPasswordOnStart) {
      await this.options.secureStore.clear('vault-key').catch(() => undefined);
    } else if (this.lastVaultKeyBase64) {
      await this.maybeStoreVaultKey(this.lastVaultKeyBase64);
    }
    applyLoginItemSetting(snapshot.settings.startWithWindows, this.options.config.testMode);
  }
}
