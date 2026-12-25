import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  StorageError,
  normalizeStoragePath,
  normalizeStoragePrefix,
  type PutOptions,
  type RootInfo,
  type StorageAdapter,
  type StorageCapabilities,
  type StorageChange,
  type StorageChangesResult,
  type StorageObject,
} from './types';

export interface FakeDriveFaults {
  offline?: boolean;
  unauthorized?: boolean;
  full?: boolean;
  /** Number of following calls that fail with rate_limited. */
  rateLimitRemaining?: number;
  /** Store an object, then lose the connection before returning it. */
  partialUploadOnce?: boolean;
  /** Hide newly written objects from this many list() calls. */
  delayListingCalls?: number;
}

export interface FakeDriveOptions {
  rootDir: string;
  rootName?: string;
  capabilities?: Partial<StorageCapabilities>;
  /** Test-only artificial delay before storing an object, used to observe progress UI. */
  putDelayMs?: number;
}

interface FakeRoot {
  id: string;
  name: string;
  trashed: boolean;
  createdAt: string;
}

interface FakeObject extends StorageObject {
  order: number;
  createdAt: string;
}

interface FakeState {
  format: 1;
  seq: number;
  root: FakeRoot | null;
  objects: Record<string, FakeObject>;
  changes: StorageChange[];
}

function emptyState(): FakeState {
  return { format: 1, seq: 0, root: null, objects: {}, changes: [] };
}

/**
 * File-backed fake Drive implementing the shared StorageAdapter interface.
 * It can simulate outages, auth loss, full storage, rate limits, partial
 * uploads and delayed listings for deterministic tests.
 */
export class FakeDriveAdapter implements StorageAdapter {
  readonly kind = 'fake-drive';
  readonly capabilities: StorageCapabilities;
  rootName: string;
  private readonly rootDir: string;
  private readonly statePath: string;
  private readonly blobDir: string;
  private readonly faults: FakeDriveFaults = {};
  private readonly delayed = new Map<string, number>();
  private readonly putDelayMs: number;

  constructor(options: FakeDriveOptions) {
    this.rootDir = options.rootDir;
    this.rootName = options.rootName ?? 'ElfSync';
    this.putDelayMs = options.putDelayMs && options.putDelayMs > 0 ? options.putDelayMs : 0;
    this.statePath = path.join(this.rootDir, 'drive.json');
    this.blobDir = path.join(this.rootDir, 'blobs');
    this.capabilities = {
      move: options.capabilities?.move ?? true,
      changes: options.capabilities?.changes ?? true,
    };
  }

  setRootName(name: string): void {
    const trimmed = String(name ?? '').trim();
    if (trimmed) this.rootName = trimmed;
  }

  setFaults(faults: Partial<FakeDriveFaults>): void {
    Object.assign(this.faults, faults);
  }

  clearFaults(): void {
    for (const key of Object.keys(this.faults) as (keyof FakeDriveFaults)[]) {
      delete this.faults[key];
    }
  }

  getFaults(): FakeDriveFaults {
    return { ...this.faults };
  }

  trashRootForTest(): void {
    const state = this.loadStateSyncForTest();
    if (!state.root) throw new StorageError('not_found', 'Root folder does not exist');
    state.root.trashed = true;
    this.saveStateSyncForTest(state);
  }

  deleteRootForTest(): void {
    const state = this.loadStateSyncForTest();
    state.root = null;
    state.objects = {};
    state.changes.push({
      type: 'delete',
      id: 'root',
      path: '',
      time: new Date().toISOString(),
    });
    state.seq += 1;
    this.saveStateSyncForTest(state);
  }

  private loadStateSyncForTest(): FakeState {
    mkdirSync(this.rootDir, { recursive: true });
    if (!existsSync(this.statePath)) return emptyState();
    return JSON.parse(readFileSync(this.statePath, 'utf8')) as FakeState;
  }

  private saveStateSyncForTest(state: FakeState): void {
    mkdirSync(this.rootDir, { recursive: true });
    writeFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  }

  private async loadState(): Promise<FakeState> {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw) as FakeState;
      if (!parsed || parsed.format !== 1) return emptyState();
      parsed.changes ??= [];
      parsed.objects ??= {};
      return parsed;
    } catch {
      return emptyState();
    }
  }

  private async saveState(state: FakeState): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const temp = `${this.statePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await renameWithRetry(temp, this.statePath);
  }

  private blobPath(id: string): string {
    return path.join(this.blobDir, `${id}.bin`);
  }

  private async checkFaults(operation: string, mutatingPut = false): Promise<void> {
    if (this.faults.offline) {
      throw new StorageError('offline', `Fake Drive is offline during ${operation}`);
    }
    if (this.faults.unauthorized) {
      throw new StorageError('unauthorized', `Fake Drive access was revoked during ${operation}`);
    }
    if ((this.faults.rateLimitRemaining ?? 0) > 0) {
      this.faults.rateLimitRemaining = (this.faults.rateLimitRemaining ?? 1) - 1;
      throw new StorageError('rate_limited', `Fake Drive rate limited ${operation}`, {
        retryAfterMs: 50,
      });
    }
    if (mutatingPut && this.faults.full) {
      throw new StorageError('full', 'Fake Drive storage is full');
    }
  }

  private activeRoot(state: FakeState): FakeRoot {
    if (!state.root || state.root.trashed) {
      throw new StorageError('not_found', 'Vault folder is missing or in the trash');
    }
    return state.root;
  }

  async ensureRoot(): Promise<RootInfo> {
    await this.checkFaults('ensureRoot');
    const state = await this.loadState();
    if (state.root) {
      if (state.root.trashed) {
        throw new StorageError('not_found', 'Vault folder is in the trash');
      }
      return { id: state.root.id, path: state.root.name };
    }
    const now = new Date().toISOString();
    state.seq += 1;
    state.root = {
      id: `folder_${state.seq}`,
      name: this.rootName,
      trashed: false,
      createdAt: now,
    };
    state.changes.push({
      type: 'put',
      id: state.root.id,
      path: this.rootName,
      time: now,
    });
    await this.saveState(state);
    return { id: state.root.id, path: state.root.name };
  }

  async rootStatus(): Promise<'ok' | 'trashed' | 'missing'> {
    await this.checkFaults('rootStatus');
    const state = await this.loadState();
    if (!state.root) return 'missing';
    return state.root.trashed ? 'trashed' : 'ok';
  }

  async restoreRootFromTrash(): Promise<void> {
    await this.checkFaults('restoreRootFromTrash');
    const state = await this.loadState();
    if (!state.root) {
      throw new StorageError('not_found', 'Vault folder no longer exists');
    }
    state.root.trashed = false;
    await this.saveState(state);
  }

  async put(storedPath: string, data: Uint8Array, options: PutOptions = {}): Promise<StorageObject> {
    const validPath = normalizeStoragePath(storedPath);
    if (this.putDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.putDelayMs));
    }
    await this.checkFaults('put', true);
    const state = await this.loadState();
    this.activeRoot(state);
    await mkdir(this.blobDir, { recursive: true });

    const now = new Date().toISOString();
    const content = new Uint8Array(data);
    let object: FakeObject;
    let created = false;

    if (options.replace) {
      const existing = Object.values(state.objects)
        .filter((entry) => entry.path === validPath)
        .sort((a, b) => b.order - a.order)[0];
      if (existing) {
        await writeFile(this.blobPath(existing.id), content);
        existing.size = content.length;
        existing.modifiedTime = now;
        object = existing;
      } else {
        object = await this.createObject(state, validPath, content, now);
        created = true;
      }
    } else {
      object = await this.createObject(state, validPath, content, now);
      created = true;
    }

    state.seq += 1;
    state.changes.push({ type: 'put', id: object.id, path: object.path, time: now });
    if (created && (this.faults.delayListingCalls ?? 0) > 0) {
      this.delayed.set(object.id, this.faults.delayListingCalls ?? 0);
    }
    await this.saveState(state);

    if (this.faults.partialUploadOnce) {
      this.faults.partialUploadOnce = false;
      throw new StorageError('offline', 'Fake Drive lost the connection after storing the object');
    }
    return this.copyObject(object);
  }

  private async createObject(
    state: FakeState,
    storedPath: string,
    content: Uint8Array,
    now: string,
  ): Promise<FakeObject> {
    state.seq += 1;
    const id = `fd_${String(state.seq).padStart(8, '0')}`;
    await writeFile(this.blobPath(id), content);
    const object: FakeObject = {
      id,
      path: storedPath,
      size: content.length,
      modifiedTime: now,
      createdAt: now,
      order: state.seq,
    };
    state.objects[id] = object;
    return object;
  }

  async get(id: string): Promise<Uint8Array> {
    await this.checkFaults('get');
    const state = await this.loadState();
    this.activeRoot(state);
    const object = state.objects[id];
    if (!object) throw new StorageError('not_found', 'Fake Drive object was not found');
    try {
      return new Uint8Array(await readFile(this.blobPath(id)));
    } catch {
      throw new StorageError('not_found', 'Fake Drive object content was not found');
    }
  }

  async list(prefix = ''): Promise<StorageObject[]> {
    const validPrefix = normalizeStoragePrefix(prefix);
    await this.checkFaults('list');
    const state = await this.loadState();
    this.activeRoot(state);

    const results = Object.values(state.objects)
      .filter((object) => object.path.startsWith(validPrefix))
      .filter((object) => !this.isDelayed(object.id))
      .sort((a, b) => a.path.localeCompare(b.path) || a.order - b.order)
      .map((object) => this.copyObject(object));

    this.tickDelayed();
    return results;
  }

  private isDelayed(id: string): boolean {
    return (this.delayed.get(id) ?? 0) > 0;
  }

  private tickDelayed(): void {
    for (const [id, remaining] of this.delayed.entries()) {
      if (remaining <= 1) this.delayed.delete(id);
      else this.delayed.set(id, remaining - 1);
    }
  }

  async move(id: string, newPath: string): Promise<StorageObject> {
    const validPath = normalizeStoragePath(newPath);
    await this.checkFaults('move');
    if (!this.capabilities.move) {
      throw new StorageError('unsupported', 'This destination cannot move files');
    }
    const state = await this.loadState();
    this.activeRoot(state);
    const object = state.objects[id];
    if (!object) throw new StorageError('not_found', 'Fake Drive object was not found');
    const previousPath = object.path;
    const now = new Date().toISOString();
    object.path = validPath;
    object.modifiedTime = now;
    state.seq += 1;
    state.changes.push({
      type: 'move',
      id,
      path: validPath,
      previousPath,
      time: now,
    });
    await this.saveState(state);
    return this.copyObject(object);
  }

  async delete(id: string): Promise<void> {
    await this.checkFaults('delete');
    const state = await this.loadState();
    this.activeRoot(state);
    const object = state.objects[id];
    if (!object) throw new StorageError('not_found', 'Fake Drive object was not found');
    const now = new Date().toISOString();
    state.seq += 1;
    delete state.objects[id];
    state.changes.push({ type: 'delete', id, path: object.path, time: now });
    await this.saveState(state);
    await rm(this.blobPath(id), { force: true });
  }

  async changes(cursor?: string): Promise<StorageChangesResult> {
    await this.checkFaults('changes');
    if (!this.capabilities.changes) {
      throw new StorageError('unsupported', 'This destination does not report changes');
    }
    const state = await this.loadState();
    const since = cursor ? Number.parseInt(cursor, 10) : 0;
    const start = Number.isFinite(since) ? since : 0;
    const changes = state.changes.slice(Math.max(0, start));
    return {
      cursor: String(state.changes.length),
      changes: changes.map((change) => ({ ...change })),
    };
  }

  private copyObject(object: FakeObject): StorageObject {
    return {
      id: object.id,
      path: object.path,
      size: object.size,
      modifiedTime: object.modifiedTime,
    };
  }
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
  throw lastError;
}
