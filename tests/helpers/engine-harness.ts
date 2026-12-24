import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ElfSyncEngine,
  type EngineOptions,
  type EngineTestHooks,
} from '../../packages/engine/src/engine';
import { FakeDriveAdapter } from '../../packages/engine/src/storage/fake-drive';

export const FAST_KDF = { opsLimit: 1, memLimitBytes: 16 * 1024 * 1024 };
export const TEST_PASSWORD = 'correct horse battery staple';

export interface Clock {
  current: Date;
  now: () => Date;
  advanceMs: (ms: number) => void;
}

export function makeClock(start = '2026-12-23T12:00:00.000Z'): Clock {
  const clock: Clock = {
    current: new Date(start),
    now: () => new Date(clock.current.getTime()),
    advanceMs: (ms: number) => {
      clock.current = new Date(clock.current.getTime() + ms);
    },
  };
  return clock;
}

export interface EngineHarness {
  rootDir: string;
  driveDir: string;
  profileDir: string;
  drive: FakeDriveAdapter;
  engine: ElfSyncEngine;
  clock: Clock;
  deviceName: string;
  cleanup: () => Promise<void>;
}

export interface HarnessOptions {
  rootDir?: string;
  driveDir?: string;
  profileDir?: string;
  deviceName?: string;
  password?: string;
  quietMs?: number;
  syncPollMs?: number;
  reconcileIntervalMs?: number;
  autoStartTimers?: boolean;
  now?: () => Date;
  clock?: Clock;
  setup?: boolean;
  storageCapabilities?: { move: boolean; changes: boolean };
  testHooks?: EngineTestHooks;
  engineOptions?: Partial<EngineOptions>;
}

const roots: string[] = [];
const allHarnesses: EngineHarness[] = [];

export async function createEngineHarness(options: HarnessOptions = {}): Promise<EngineHarness> {
  const rootDir = options.rootDir ?? (await mkdtemp(path.join(tmpdir(), 'elfsync-engine-')));
  if (!options.rootDir) roots.push(rootDir);
  const driveDir = options.driveDir ?? path.join(rootDir, 'drive');
  const profileDir = options.profileDir ?? path.join(rootDir, 'profile');
  const clock = options.clock ?? makeClock();
  const deviceName = options.deviceName ?? 'OFFICE-PC';
  const drive = new FakeDriveAdapter({
    rootDir: driveDir,
    capabilities: options.storageCapabilities ?? { move: true, changes: true },
  });
  const engine = new ElfSyncEngine({
    profileDir,
    storage: drive,
    deviceName,
    now: options.now ?? clock.now,
    quietMs: options.quietMs ?? 25,
    syncPollMs: options.syncPollMs ?? 60_000,
    reconcileIntervalMs: options.reconcileIntervalMs ?? 3_600_000,
    retryBaseMs: 15,
    retryMaxMs: 80,
    queueTickMs: 15,
    autoStartTimers: options.autoStartTimers ?? true,
    kdfOverrides: FAST_KDF,
    testHooks: options.testHooks,
    ...options.engineOptions,
  });
  await engine.init();
  if (options.setup !== false) {
    await engine.setupNewVault({ password: options.password ?? TEST_PASSWORD });
  }
  const harness: EngineHarness = {
    rootDir,
    driveDir,
    profileDir,
    drive,
    engine,
    clock,
    deviceName,
    cleanup: async () => {
      await engine.shutdown().catch(() => undefined);
      if (!options.rootDir) {
        await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  };
  allHarnesses.push(harness);
  return harness;
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
  intervalMs = 15,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export async function waitForQueueEmpty(engine: ElfSyncEngine, timeoutMs = 20_000): Promise<void> {
  await waitFor(() => engine.getRawState().uploadQueue.length === 0, timeoutMs);
}

export interface DriveSnapshot {
  objects: Array<{ id: string; path: string; size: number; sha256: string }>;
}

/** Snapshot every stored object's metadata and content hash through a fresh adapter. */
export async function snapshotDrive(driveDir: string): Promise<DriveSnapshot> {
  const adapter = new FakeDriveAdapter({ rootDir: driveDir });
  const listed = await adapter.list();
  const objects = [];
  for (const object of listed.sort((a, b) => a.id.localeCompare(b.id))) {
    const bytes = await adapter.get(object.id);
    objects.push({
      id: object.id,
      path: object.path,
      size: object.size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  return { objects };
}

export async function snapshotDirectory(dir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function walk(current: string, prefix: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(abs, rel);
      else if (entry.isFile()) {
        const bytes = await readFile(abs);
        result[rel] = createHash('sha256').update(bytes).digest('hex');
      }
    }
  }
  await walk(dir, '');
  return result;
}

export async function readAllBytesUnder(dir: string): Promise<Buffer[]> {
  const buffers: Buffer[] = [];
  async function walk(current: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile()) buffers.push(await readFile(abs));
    }
  }
  await walk(dir);
  return buffers;
}

/** Simulate a user downloading the whole backup folder from the Drive website. */
export async function exportDriveToFolder(driveDir: string, destination: string): Promise<void> {
  const adapter = new FakeDriveAdapter({ rootDir: driveDir });
  const objects = await adapter.list();
  for (const object of objects) {
    const bytes = await adapter.get(object.id);
    const target = path.join(destination, ...object.path.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
}

export async function cleanupRoots(): Promise<void> {
  const harnesses = allHarnesses.splice(0);
  for (const harness of harnesses) {
    await harness.engine.shutdown().catch(() => undefined);
  }
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
