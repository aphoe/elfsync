import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeDriveAdapter } from '../../packages/engine/src/storage/fake-drive';
import { StorageError } from '../../packages/engine/src/storage/types';
import { runStorageContract } from '../contracts/storage-contract';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'elfsync-fake-drive-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

runStorageContract('fake Drive (full capabilities)', async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'elfsync-contract-full-'));
  return {
    adapter: new FakeDriveAdapter({
      rootDir,
      rootName: 'ElfSync',
      capabilities: { move: true, changes: true },
    }),
    cleanup: async () => {
      await rm(rootDir, { recursive: true, force: true });
    },
  };
});

runStorageContract('fake Drive (listing comparison fallback)', async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'elfsync-contract-fallback-'));
  return {
    adapter: new FakeDriveAdapter({
      rootDir,
      rootName: 'ElfSync',
      capabilities: { move: false, changes: false },
    }),
    cleanup: async () => {
      await rm(rootDir, { recursive: true, force: true });
    },
  };
});

describe('fake Drive fault injection', () => {
  it('simulates offline, unauthorised, full, and rate-limited failures with common errors', async () => {
    const adapter = new FakeDriveAdapter({ rootDir: dir });
    await adapter.ensureRoot();

    adapter.setFaults({ offline: true });
    await expect(adapter.put('files/a.enc', new Uint8Array([1]))).rejects.toMatchObject({
      kind: 'offline',
    });
    adapter.clearFaults();

    adapter.setFaults({ unauthorized: true });
    await expect(adapter.list()).rejects.toMatchObject({ kind: 'unauthorized' });
    adapter.clearFaults();

    adapter.setFaults({ full: true });
    await expect(adapter.put('files/a.enc', new Uint8Array([1]))).rejects.toMatchObject({
      kind: 'full',
    });
    adapter.clearFaults();

    adapter.setFaults({ rateLimitRemaining: 2 });
    await expect(adapter.put('files/a.enc', new Uint8Array([1]))).rejects.toMatchObject({
      kind: 'rate_limited',
    });
    await expect(adapter.list()).rejects.toMatchObject({ kind: 'rate_limited' });
    const ok = await adapter.put('files/a.enc', new Uint8Array([1]));
    expect(ok.id).toBeTruthy();
  });

  it('supports an artificial put delay for deterministic progress UI tests', async () => {
    const adapter = new FakeDriveAdapter({ rootDir: dir, putDelayMs: 40 });
    await adapter.ensureRoot();
    const started = Date.now();
    await adapter.put('files/slow.enc', new Uint8Array([1, 2, 3]));
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
  });

  it('simulates a partial upload: the object is stored, then the connection is lost', async () => {
    const adapter = new FakeDriveAdapter({ rootDir: dir });
    await adapter.ensureRoot();
    adapter.setFaults({ partialUploadOnce: true });
    await expect(adapter.put('files/partial.enc', new Uint8Array([4, 5, 6]))).rejects.toMatchObject({
      kind: 'offline',
    });
    const listed = await adapter.list('files/');
    expect(listed.map((o) => o.path)).toContain('files/partial.enc');
    expect(await adapter.get(listed[0]!.id)).toEqual(Uint8Array.from([4, 5, 6]));
    const next = await adapter.put('files/next.enc', new Uint8Array([7]));
    expect(next.id).toBeTruthy();
  });

  it('simulates delayed listings for newly written objects', async () => {
    const adapter = new FakeDriveAdapter({ rootDir: dir });
    await adapter.ensureRoot();
    adapter.setFaults({ delayListingCalls: 2 });
    const object = await adapter.put('files/late.enc', new Uint8Array([1, 2]));
    expect((await adapter.list('files/')).map((o) => o.id)).not.toContain(object.id);
    expect((await adapter.list('files/')).map((o) => o.id)).not.toContain(object.id);
    expect((await adapter.list('files/')).map((o) => o.id)).toContain(object.id);
  });

  it('reports the root folder as trashed until restored, and can be rebuilt if deleted', async () => {
    const adapter = new FakeDriveAdapter({ rootDir: dir });
    const root = await adapter.ensureRoot();
    adapter.trashRootForTest();
    expect(await adapter.rootStatus()).toBe('trashed');
    await expect(adapter.put('files/x.enc', new Uint8Array([1]))).rejects.toMatchObject({
      kind: 'not_found',
    });
    await adapter.restoreRootFromTrash();
    expect(await adapter.rootStatus()).toBe('ok');
    expect((await adapter.ensureRoot()).id).toBe(root.id);

    adapter.deleteRootForTest();
    expect(await adapter.rootStatus()).toBe('missing');
    const rebuilt = await adapter.ensureRoot();
    expect(rebuilt.id).not.toBe(root.id);
    expect(await adapter.rootStatus()).toBe('ok');
  });

  it('normalizes every error to the common StorageError type', async () => {
    const adapter = new FakeDriveAdapter({ rootDir: dir });
    await adapter.ensureRoot();
    const error = await adapter.get('missing-id').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StorageError);
    expect((error as StorageError).kind).toBe('not_found');
  });
});
