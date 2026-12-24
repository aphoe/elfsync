import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { hashContent, ready } from './crypto';
import {
  ObjectIntegrityError,
  decryptFileObject,
  decryptRecordObject,
  decryptSnapshotObject,
  parseEnvelope,
} from './objects';
import {
  fileDeletedAtFromHeads,
  getHeads,
  versionsForFile,
} from './records';
import { createDefaultState } from './state';
import type { ProfileState, RemoteOp } from './types';
import {
  parseVaultDocument,
  unlockVaultWithPassword,
  unlockVaultWithRecoveryKey,
  VaultError,
} from './vault';

export interface OfflineCredential {
  password?: string;
  recoveryKey?: string;
}

export interface OfflineFileInfo {
  originalPath: string;
  contentHash: string;
  size: number;
  objectId: string;
  content: Uint8Array;
}

export interface OfflineVersionEntry {
  versionId: string;
  deviceId: string;
  createdAt: string;
  deleted: boolean;
  size: number;
  contentHash: string;
  kind: string;
  current: boolean;
  encryptedFile: string | null;
}

export interface OfflineBrowseEntry {
  fileId: string;
  itemId: string;
  relativePath: string;
  originalPath: string;
  deleted: boolean;
  deletedAt: string | null;
  currentVersionId: string | null;
  versions: OfflineVersionEntry[];
}

export interface OfflineRestoreRestored {
  fileId: string;
  versionId: string;
  originalPath: string;
  outputPath: string;
  contentHash: string;
}

export interface OfflineRestoreIssue {
  fileId?: string;
  versionId?: string;
  originalPath: string;
  reason: string;
  previousVersionId?: string;
}

export interface OfflineRestoreSummary {
  restored: OfflineRestoreRestored[];
  skipped: OfflineRestoreIssue[];
  failed: OfflineRestoreIssue[];
}

export async function unlockOfflineVault(
  vaultPath: string,
  credential: OfflineCredential,
): Promise<{ vaultKey: Uint8Array; document: ReturnType<typeof parseVaultDocument> }> {
  await ready();
  const doc = parseVaultDocument(await readFile(vaultPath, 'utf8'));
  if (credential.recoveryKey) {
    return { vaultKey: await unlockVaultWithRecoveryKey(doc, credential.recoveryKey), document: doc };
  }
  if (credential.password) {
    return { vaultKey: await unlockVaultWithPassword(doc, credential.password), document: doc };
  }
  throw new VaultError('wrong_password', 'A password or recovery key is required');
}

/** Restore one `.enc` file downloaded from Drive alongside `vault.json`. */
export async function decryptOfflineFile(input: {
  encryptedFile: string;
  vaultPath: string;
  password?: string;
  recoveryKey?: string;
}): Promise<OfflineFileInfo> {
  const { vaultKey } = await unlockOfflineVault(input.vaultPath, {
    password: input.password,
    recoveryKey: input.recoveryKey,
  });
  const bytes = new Uint8Array(await readFile(input.encryptedFile));
  const envelope = parseEnvelope(bytes);
  const { payload, content } = decryptFileObject(vaultKey, bytes, {
    objectId: envelope.objectId,
  });
  if (hashContent(content) !== payload.contentHash || content.length !== payload.size) {
    throw new ObjectIntegrityError('hash_mismatch', 'File failed its hash check');
  }
  return {
    originalPath: payload.path,
    contentHash: payload.contentHash,
    size: payload.size,
    objectId: payload.objectId,
    content,
  };
}

export interface OfflineFolder {
  folder: string;
  entries: OfflineBrowseEntry[];
  readVersion: (versionId: string) => Promise<Uint8Array>;
  previousVersionFor: (fileId: string, versionId: string) => string | null;
  restoreAll: (outputDir: string) => Promise<OfflineRestoreSummary>;
  restoreFile: (input: {
    fileId: string;
    versionId?: string;
    outputPath: string;
  }) => Promise<OfflineRestoreSummary>;
}

async function collectFolderFiles(folder: string): Promise<string[]> {
  const results: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) results.push(absolute);
    }
  };
  await walk(folder);
  return results;
}

/**
 * Open a whole downloaded backup folder with no Google sign-in. The index is
 * rebuilt from encrypted snapshots/records; encrypted objects are found by
 * their clear envelope Object ID, then verified by AEAD and content hash.
 */
export async function openOfflineFolder(
  folder: string,
  credential: OfflineCredential,
): Promise<OfflineFolder> {
  await ready();
  const root = path.resolve(folder);
  const vaultPath = path.join(root, 'vault.json');
  if (!existsSync(vaultPath)) {
    throw new Error(`vault.json was not found in ${folder}`);
  }
  const { vaultKey } = await unlockOfflineVault(vaultPath, credential);
  const allFiles = await collectFolderFiles(root);

  // Map Object IDs to downloaded encrypted object paths.
  const objectByObjectId = new Map<string, string>();
  for (const file of allFiles) {
    if (!file.endsWith('.enc') && !file.endsWith('.enc.json')) continue;
    const normalized = file.split(path.sep).join('/');
    if (normalized.includes('/records/') || normalized.includes('/snapshots/')) continue;
    try {
      const bytes = new Uint8Array(await readFile(file));
      const envelope = parseEnvelope(bytes);
      objectByObjectId.set(envelope.objectId, file);
    } catch {
      // Not an encrypted object envelope; leave it for the integrity check to
      // report if a version points at it.
    }
  }

  const state: ProfileState = createDefaultState('offline-tool', new Date());
  const snapshotFiles = allFiles
    .filter((file) => file.split(path.sep).join('/').includes('/snapshots/') && file.endsWith('.enc'))
    .sort();
  let loadedSnapshot = false;
  for (const snapshotFile of snapshotFiles) {
    try {
      const bytes = new Uint8Array(await readFile(snapshotFile));
      const payload = decryptSnapshotObject(vaultKey, bytes);
      state.items = payload.items;
      state.files = payload.files;
      state.versions = payload.versions;
      state.devices = payload.devices;
      state.removedItemIds = payload.removedItemIds ?? {};
      state.removedFileIds = payload.removedFileIds ?? {};
      state.removedVersionIds = payload.removedVersionIds ?? {};
      loadedSnapshot = true;
    } catch {
      // Try another snapshot; a later record replay still has a chance.
    }
  }
  if (!loadedSnapshot) {
    state.items = [];
    state.files = [];
    state.versions = [];
  }

  const recordEntries: Array<{ createdAt: string; deviceId: string; recordNo: number; ops: RemoteOp[] }> = [];
  for (const recordFile of allFiles) {
    const normalized = recordFile.split(path.sep).join('/');
    if (!normalized.includes('/records/') || !recordFile.endsWith('.enc')) continue;
    try {
      const bytes = new Uint8Array(await readFile(recordFile));
      const { payload } = decryptRecordObject(vaultKey, bytes);
      recordEntries.push({
        createdAt: payload.createdAt,
        deviceId: payload.deviceId,
        recordNo: payload.recordNo,
        ops: payload.ops,
      });
    } catch {
      // Ignore an unreadable record; snapshot plus other records still work.
    }
  }
  recordEntries.sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      a.deviceId.localeCompare(b.deviceId) ||
      a.recordNo - b.recordNo,
  );
  // Import applyRemoteOps lazily at top-level (kept here to make ordering clear).
  const { applyRemoteOps } = await import('./records');
  for (const record of recordEntries) applyRemoteOps(state, record.ops);

  const versionById = new Map(state.versions.map((version) => [version.id, version]));
  const entries: OfflineBrowseEntry[] = [];
  for (const file of state.files) {
    if (state.removedFileIds[file.id]) continue;
    const item = state.items.find((entry) => entry.id === file.itemId);
    if (!item || state.removedItemIds[item.id]) continue;
    const versions = versionsForFile(state, file.id);
    const heads = getHeads(versions);
    const headIds = new Set(heads.map((head) => head.id));
    const deletedAt = fileDeletedAtFromHeads(heads);
    const current = heads.length === 1 ? heads[0]! : heads.find((head) => !head.deleted) ?? heads[0] ?? null;
    const originalPath = path.join(item.originalRoot, ...file.relativePath.split('/'));
    entries.push({
      fileId: file.id,
      itemId: item.id,
      relativePath: file.relativePath,
      originalPath,
      deleted: Boolean(deletedAt),
      deletedAt,
      currentVersionId: current && !current.deleted ? current.id : null,
      versions: [...versions]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map((version) => ({
          versionId: version.id,
          deviceId: version.deviceId,
          createdAt: version.createdAt,
          deleted: version.deleted,
          size: version.size,
          contentHash: version.contentHash,
          kind: version.kind,
          current: headIds.has(version.id),
          encryptedFile: version.objectId ? objectByObjectId.get(version.objectId) ?? null : null,
        })),
    });
  }
  entries.sort((a, b) => a.originalPath.localeCompare(b.originalPath) || a.fileId.localeCompare(b.fileId));

  const readVersion = async (versionId: string): Promise<Uint8Array> => {
    const version = versionById.get(versionId);
    if (!version) throw new Error('That version is not in this backup folder');
    if (version.deleted || !version.objectId || !version.objectPath) {
      throw new ObjectIntegrityError('malformed', 'That version has no encrypted file');
    }
    const encryptedFile = objectByObjectId.get(version.objectId);
    if (!encryptedFile) {
      throw new ObjectIntegrityError('malformed', 'The encrypted file for this version is missing from the folder');
    }
    const bytes = new Uint8Array(await readFile(encryptedFile));
    const { content } = decryptFileObject(vaultKey, bytes, {
      objectId: version.objectId,
      path: version.objectPath,
    });
    if (
      content.length !== version.size ||
      hashContent(content) !== version.contentHash
    ) {
      throw new ObjectIntegrityError('hash_mismatch', 'Decrypted file failed its hash check');
    }
    return content;
  };

  const previousVersionFor = (fileId: string, versionId: string): string | null => {
    const versions = versionsForFile(state, fileId)
      .filter((version) => version.id !== versionId && !version.deleted && version.objectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    return versions[0]?.id ?? null;
  };

  const writeVerified = async (outputPath: string, content: Uint8Array): Promise<void> => {
    await mkdir(path.dirname(outputPath), { recursive: true });
    const temp = `${outputPath}.elfsync-tmp-${Math.random().toString(16).slice(2)}`;
    await writeFile(temp, content);
    try {
      const back = new Uint8Array(await readFile(temp));
      if (hashContent(back) !== hashContent(content)) {
        throw new ObjectIntegrityError('hash_mismatch', 'Temporary copy failed its hash check');
      }
      try {
        await rename(temp, outputPath);
      } catch {
        await rm(outputPath, { force: true }).catch(() => undefined);
        await rename(temp, outputPath);
      }
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  };

  const resolveEntryVersion = (
    entry: OfflineBrowseEntry,
    requestedVersionId?: string,
  ): OfflineVersionEntry | null => {
    if (requestedVersionId) {
      return entry.versions.find((version) => version.versionId === requestedVersionId) ?? null;
    }
    if (entry.currentVersionId) {
      return entry.versions.find((version) => version.versionId === entry.currentVersionId) ?? null;
    }
    return (
      entry.versions.find((version) => !version.deleted && version.encryptedFile) ??
      entry.versions.find((version) => !version.deleted) ??
      null
    );
  };

  const restoreVersion = async (
    entry: OfflineBrowseEntry,
    version: OfflineVersionEntry,
    outputPath: string,
  ): Promise<OfflineRestoreSummary> => {
    const summary: OfflineRestoreSummary = { restored: [], skipped: [], failed: [] };
    if (version.deleted) {
      summary.skipped.push({
        fileId: entry.fileId,
        versionId: version.versionId,
        originalPath: entry.originalPath,
        reason: 'deleted',
      });
      return summary;
    }
    try {
      const content = await readVersion(version.versionId);
      await writeVerified(outputPath, content);
      summary.restored.push({
        fileId: entry.fileId,
        versionId: version.versionId,
        originalPath: entry.originalPath,
        outputPath,
        contentHash: version.contentHash,
      });
    } catch (error) {
      const previous = previousVersionFor(entry.fileId, version.versionId);
      summary.failed.push({
        fileId: entry.fileId,
        versionId: version.versionId,
        originalPath: entry.originalPath,
        reason:
          error instanceof ObjectIntegrityError
            ? `Integrity check failed (${error.code}); refusing to restore`
            : error instanceof Error
              ? error.message
              : 'Could not decrypt this file',
        ...(previous ? { previousVersionId: previous } : {}),
      });
    }
    return summary;
  };

  return {
    folder: root,
    entries,
    readVersion,
    previousVersionFor,
    restoreAll: async (outputDir: string): Promise<OfflineRestoreSummary> => {
      const summary: OfflineRestoreSummary = { restored: [], skipped: [], failed: [] };
      for (const entry of entries) {
        if (entry.deleted) continue;
        if (!entry.currentVersionId) {
          summary.skipped.push({
            fileId: entry.fileId,
            originalPath: entry.originalPath,
            reason: 'deleted',
          });
          continue;
        }
        const version = entry.versions.find((v) => v.versionId === entry.currentVersionId);
        if (!version) continue;
        const outputPath = path.join(outputDir, ...entry.relativePath.split('/'));
        const one = await restoreVersion(entry, version, outputPath);
        summary.restored.push(...one.restored);
        summary.skipped.push(...one.skipped);
        summary.failed.push(...one.failed);
      }
      return summary;
    },
    restoreFile: async (input): Promise<OfflineRestoreSummary> => {
      const entry = entries.find((candidate) => candidate.fileId === input.fileId);
      if (!entry) {
        return {
          restored: [],
          skipped: [],
          failed: [
            {
              fileId: input.fileId,
              originalPath: input.fileId,
              reason: 'File ID is not in this backup folder',
            },
          ],
        };
      }
      const version = resolveEntryVersion(entry, input.versionId);
      if (!version) {
        return {
          restored: [],
          skipped: [],
          failed: [
            {
              fileId: entry.fileId,
              versionId: input.versionId,
              originalPath: entry.originalPath,
              reason: 'Version is not in this backup folder',
            },
          ],
        };
      }
      return restoreVersion(entry, version, input.outputPath);
    },
  };
}

export function formatOfflineList(folder: OfflineFolder): string {
  const lines: string[] = [];
  for (const entry of folder.entries) {
    lines.push(`${entry.originalPath}${entry.deleted ? ' [deleted]' : ''}`);
    for (const version of entry.versions) {
      const current = version.current ? ' current' : '';
      const deleted = version.deleted ? ' deleted' : '';
      lines.push(
        `  ${version.versionId}  ${version.createdAt}  ${version.size} bytes  ${version.kind}${current}${deleted}`,
      );
    }
  }
  return lines.join('\n');
}
