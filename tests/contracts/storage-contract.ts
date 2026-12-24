import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StorageAdapter } from '../../packages/engine/src/storage/types';
import { StorageError } from '../../packages/engine/src/storage/types';

export interface StorageContractHarness {
  adapter: StorageAdapter;
  cleanup: () => Promise<void>;
}

/**
 * One shared adapter suite. The fake Drive runs it in `fake-drive.test.ts`;
 * the real Google Drive run uses the same suite in `tests/drive`.
 */
export function runStorageContract(
  name: string,
  createHarness: () => Promise<StorageContractHarness>,
): void {
  describe(`storage adapter contract: ${name}`, () => {
    let harness: StorageContractHarness;
    let adapter: StorageAdapter;
    const run = `${Date.now()}-${Math.random().toString(16).slice(2)}`;

    beforeAll(async () => {
      harness = await createHarness();
      adapter = harness.adapter;
      await adapter.ensureRoot();
    });

    afterAll(async () => {
      await harness?.cleanup();
    });

    it('creates and finds its root folder', async () => {
      const root = await adapter.ensureRoot();
      expect(root.id).toBeTruthy();
      expect(root.path).toBeTruthy();
      expect(await adapter.rootStatus()).toBe('ok');
    });

    it('puts, lists, and gets encrypted bytes unchanged', async () => {
      const bytes = Uint8Array.from([0, 1, 2, 255, 128, 64, 10, 13]);
      const object = await adapter.put(`files/${run}/a.bin.enc`, bytes);
      expect(object.id).toBeTruthy();
      expect(object.path).toBe(`files/${run}/a.bin.enc`);
      expect(object.size).toBe(bytes.length);
      expect(await adapter.get(object.id)).toEqual(bytes);

      const listed = await adapter.list(`files/${run}/`);
      expect(listed.map((o) => o.path)).toContain(`files/${run}/a.bin.enc`);
      expect(listed.every((o) => o.path.startsWith(`files/${run}/`))).toBe(true);
      expect((await adapter.list('unrelated/')).length).toBe(0);
    });

    it('creates a new object when putting to an existing path and replaces only when asked', async () => {
      const first = await adapter.put(`files/${run}/dup.txt.enc`, new TextEncoder().encode('one'));
      const second = await adapter.put(`files/${run}/dup.txt.enc`, new TextEncoder().encode('two'));
      expect(second.id).not.toBe(first.id);
      expect(new TextDecoder().decode(await adapter.get(first.id))).toBe('one');
      expect(new TextDecoder().decode(await adapter.get(second.id))).toBe('two');

      const replaced = await adapter.put(`files/${run}/dup.txt.enc`, new TextEncoder().encode('three'), {
        replace: true,
      });
      expect(replaced.id).toBe(second.id);
      expect(new TextDecoder().decode(await adapter.get(second.id))).toBe('three');
    });

    it('moves an object without changing its id or bytes', async () => {
      const bytes = new TextEncoder().encode('move-me');
      const object = await adapter.put(`files/${run}/move/source.enc`, bytes);
      if (!adapter.capabilities.move) {
        await expect(adapter.move(object.id, `history/${run}/source.enc`)).rejects.toBeInstanceOf(
          StorageError,
        );
        return;
      }
      const moved = await adapter.move(object.id, `history/${run}/source.enc`);
      expect(moved.id).toBe(object.id);
      expect(moved.path).toBe(`history/${run}/source.enc`);
      expect(await adapter.get(object.id)).toEqual(bytes);
      const listed = await adapter.list(`history/${run}/`);
      expect(listed.map((o) => o.id)).toContain(object.id);
    });

    it('deletes an object and reports not_found afterwards', async () => {
      const object = await adapter.put(`files/${run}/delete.enc`, new Uint8Array([9, 8, 7]));
      await adapter.delete(object.id);
      await expect(adapter.get(object.id)).rejects.toMatchObject({ kind: 'not_found' });
      expect((await adapter.list(`files/${run}/`)).map((o) => o.id)).not.toContain(object.id);
      await expect(adapter.delete(object.id)).rejects.toMatchObject({ kind: 'not_found' });
    });

    it('reports ordered changes with a resumable cursor when supported', async () => {
      if (!adapter.capabilities.changes) {
        await expect(adapter.changes()).rejects.toMatchObject({ kind: 'unsupported' });
        return;
      }
      const start = await adapter.changes();
      const a = await adapter.put(`records/${run}/1.enc`, new Uint8Array([1]));
      const b = await adapter.put(`records/${run}/2.enc`, new Uint8Array([2]));
      if (adapter.capabilities.move) {
        await adapter.move(b.id, `history/${run}/2.enc`);
      }
      await adapter.delete(a.id);
      const delta = await adapter.changes(start.cursor);
      expect(delta.cursor).not.toBe(start.cursor);
      const kinds = delta.changes.map((c) => c.type);
      expect(kinds).toContain('put');
      expect(kinds).toContain('delete');
      if (adapter.capabilities.move) expect(kinds).toContain('move');
      expect((await adapter.changes(delta.cursor)).changes.length).toBe(0);
    });

    it('refuses unsafe paths', async () => {
      await expect(adapter.put('../escape.enc', new Uint8Array([1]))).rejects.toMatchObject({
        kind: 'invalid',
      });
      await expect(adapter.put('/absolute.enc', new Uint8Array([1]))).rejects.toMatchObject({
        kind: 'invalid',
      });
      await expect(adapter.put('files\\bad.enc', new Uint8Array([1]))).rejects.toMatchObject({
        kind: 'invalid',
      });
    });
  });
}
