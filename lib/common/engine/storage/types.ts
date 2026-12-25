/** Common storage errors the engine understands. Adapters map their own errors. */
export type StorageErrorKind =
  | 'offline'
  | 'unauthorized'
  | 'full'
  | 'rate_limited'
  | 'not_found'
  | 'conflict'
  | 'invalid'
  | 'unsupported'
  | 'unknown';

export interface StorageErrorOptions {
  status?: number;
  retryAfterMs?: number;
  cause?: unknown;
}

export class StorageError extends Error {
  readonly kind: StorageErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(kind: StorageErrorKind, message: string, options: StorageErrorOptions = {}) {
    super(message);
    this.name = 'StorageError';
    this.kind = kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    if (options.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export interface StorageCapabilities {
  /** True when the adapter can move an object while keeping its storage ID. */
  move: boolean;
  /** True when the adapter can report changes after a cursor. */
  changes: boolean;
}

export interface StorageObject {
  id: string;
  path: string;
  size: number;
  modifiedTime: string;
  etag?: string;
}

export interface StorageChange {
  type: 'put' | 'delete' | 'move';
  id: string;
  path: string;
  previousPath?: string;
  time: string;
}

export interface StorageChangesResult {
  cursor: string;
  changes: StorageChange[];
}

export interface PutOptions {
  /**
   * Replace the content of the object at this exact path instead of creating a
   * new object. Encrypted content objects never use this; only mutable vault
   * metadata may.
   */
  replace?: boolean;
}

export interface RootInfo {
  id: string;
  path: string;
}

export interface StorageAdapter {
  readonly kind: string;
  readonly capabilities: StorageCapabilities;
  /** Optional: change the readable root folder name before first setup/restore. */
  setRootName?(name: string): void;

  /** Create the app's root folder if missing; throws not_found if it is trashed. */
  ensureRoot(): Promise<RootInfo>;
  rootStatus(): Promise<'ok' | 'trashed' | 'missing'>;
  restoreRootFromTrash(): Promise<void>;

  put(path: string, data: Uint8Array, options?: PutOptions): Promise<StorageObject>;
  get(id: string): Promise<Uint8Array>;
  list(prefix?: string): Promise<StorageObject[]>;
  move(id: string, newPath: string): Promise<StorageObject>;
  delete(id: string): Promise<void>;
  changes(cursor?: string): Promise<StorageChangesResult>;
}

/** Validate a POSIX-style path relative to the app's root folder. */
export function normalizeStoragePath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new StorageError('invalid', 'Storage path is empty');
  }
  if (input.includes('\0') || input.includes('\\') || input.startsWith('/')) {
    throw new StorageError('invalid', `Unsafe storage path: ${input}`);
  }
  const segments = input.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new StorageError('invalid', `Unsafe storage path: ${input}`);
    }
  }
  return input;
}

export function normalizeStoragePrefix(input = ''): string {
  if (!input) return '';
  if (input.includes('\0') || input.includes('\\') || input.startsWith('/')) {
    throw new StorageError('invalid', `Unsafe storage prefix: ${input}`);
  }
  const trimmed = input.endsWith('/') ? input.slice(0, -1) : input;
  if (!trimmed) return '';
  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      throw new StorageError('invalid', `Unsafe storage prefix: ${input}`);
    }
  }
  return input;
}

export function asStorageError(error: unknown): StorageError {
  if (error instanceof StorageError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new StorageError('unknown', message, { cause: error });
}

/**
 * Move an object, falling back to copy-then-delete when the adapter cannot
 * move files. The returned object has the new storage ID in fallback mode.
 */
export async function moveStorageObject(
  adapter: StorageAdapter,
  id: string,
  newPath: string,
): Promise<StorageObject> {
  if (adapter.capabilities.move) {
    return adapter.move(id, newPath);
  }
  const listed = await adapter.list();
  const existing = listed.find((entry) => entry.id === id);
  if (!existing) {
    throw new StorageError('not_found', 'Object to move was not found');
  }
  const bytes = await adapter.get(id);
  const created = await adapter.put(newPath, bytes);
  await adapter.delete(id);
  return created;
}
