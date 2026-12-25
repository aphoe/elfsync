import { safeStorage } from 'electron';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GoogleTokenSet, GoogleTokenStore } from '../common/engine/storage/google-oauth';

type SafeStorageAsync = typeof safeStorage & {
  isAsyncEncryptionAvailable?: () => Promise<boolean>;
  encryptStringAsync?: (plainText: string) => Promise<Buffer>;
  decryptStringAsync?: (encrypted: Buffer) => Promise<{ result: string; shouldReEncrypt?: boolean }>;
};

/**
 * Stores secrets encrypted with Electron safeStorage. Files never contain
 * plaintext tokens or vault keys.
 */
export class SecureStore {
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
    await rm(this.filePath(name), { force: true }).catch(() => undefined);
  }
}

export class GoogleTokenFileStore implements GoogleTokenStore {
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
