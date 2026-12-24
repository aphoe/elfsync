import type {
  FileRecord,
  ItemRecord,
  ProfileState,
  RemoteOp,
  VersionRecord,
} from './types';

/** Apply one idempotent remote operation to the in-memory remote index. */
export function applyRemoteOp(state: ProfileState, op: RemoteOp): void {
  switch (op.type) {
    case 'upsertItem': {
      const removedAt = state.removedItemIds[op.item.id];
      if (removedAt && removedAt >= op.item.updatedAt) return;
      const index = state.items.findIndex((item) => item.id === op.item.id);
      if (index === -1) {
        state.items.push(clone(op.item));
      } else if ((state.items[index]!.updatedAt ?? '') <= op.item.updatedAt) {
        state.items[index] = clone(op.item);
      }
      break;
    }
    case 'upsertFile': {
      const removedAt = state.removedFileIds[op.file.id];
      if (removedAt && removedAt >= op.file.updatedAt) return;
      const index = state.files.findIndex((file) => file.id === op.file.id);
      if (index === -1) {
        state.files.push(clone(op.file));
      } else if ((state.files[index]!.updatedAt ?? '') <= op.file.updatedAt) {
        state.files[index] = clone(op.file);
      }
      break;
    }
    case 'upsertVersion': {
      if (state.removedVersionIds[op.version.id]) return;
      const index = state.versions.findIndex((version) => version.id === op.version.id);
      if (index === -1) state.versions.push(clone(op.version));
      else state.versions[index] = clone(op.version);
      break;
    }
    case 'removeVersion': {
      state.removedVersionIds[op.versionId] = op.at;
      state.versions = state.versions.filter((version) => version.id !== op.versionId);
      delete state.storageLocations[op.versionId];
      break;
    }
    case 'removeFile': {
      state.removedFileIds[op.fileId] = op.at;
      const removedVersions = state.versions.filter((version) => version.fileId === op.fileId);
      for (const version of removedVersions) {
        state.removedVersionIds[version.id] = op.at;
        delete state.storageLocations[version.id];
      }
      state.versions = state.versions.filter((version) => version.fileId !== op.fileId);
      state.files = state.files.filter((file) => file.id !== op.fileId);
      delete state.localHeadByFile[op.fileId];
      break;
    }
    case 'removeItem': {
      state.removedItemIds[op.itemId] = op.at;
      const files = state.files.filter((file) => file.itemId === op.itemId);
      for (const file of files) {
        state.removedFileIds[file.id] = op.at;
        for (const version of state.versions.filter((entry) => entry.fileId === file.id)) {
          state.removedVersionIds[version.id] = op.at;
          delete state.storageLocations[version.id];
        }
      }
      state.versions = state.versions.filter((version) => version.itemId !== op.itemId);
      state.files = state.files.filter((file) => file.itemId !== op.itemId);
      state.items = state.items.filter((item) => item.id !== op.itemId);
      for (const file of files) delete state.localHeadByFile[file.id];
      break;
    }
    case 'upsertDevice': {
      const existing = state.devices[op.device.id];
      if (
        !existing ||
        existing.lastSeen < op.device.lastSeen ||
        existing.latestRecordNo < op.device.latestRecordNo
      ) {
        state.devices[op.device.id] = { ...existing, ...clone(op.device) };
      }
      break;
    }
  }
}

export function applyRemoteOps(state: ProfileState, ops: RemoteOp[]): void {
  for (const op of ops) applyRemoteOp(state, op);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function versionsForFile(state: ProfileState, fileId: string): VersionRecord[] {
  return state.versions
    .filter((version) => version.fileId === fileId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function versionsForItem(state: ProfileState, itemId: string): VersionRecord[] {
  return state.versions.filter((version) => version.itemId === itemId);
}

/** Tips of the version DAG: versions that are not a parent of another version. */
export function getHeads(versions: VersionRecord[]): VersionRecord[] {
  if (versions.length === 0) return [];
  const ids = new Set(versions.map((version) => version.id));
  const parentIds = new Set<string>();
  for (const version of versions) {
    for (const parent of version.parentVersionIds) {
      if (ids.has(parent)) parentIds.add(parent);
    }
  }
  return versions
    .filter((version) => !parentIds.has(version.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function headsForFile(state: ProfileState, fileId: string): VersionRecord[] {
  return getHeads(versionsForFile(state, fileId));
}

function ancestorSet(version: VersionRecord, byId: Map<string, VersionRecord>): Set<string> {
  const seen = new Set<string>();
  const stack = [version.id];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const current = byId.get(id);
    if (!current) continue;
    for (const parent of current.parentVersionIds) stack.push(parent);
  }
  return seen;
}

/** Deepest common ancestor of two or more heads, or null if none survives. */
export function findCommonBase(versions: VersionRecord[], heads: VersionRecord[]): VersionRecord | null {
  if (heads.length < 2) return null;
  const byId = new Map(versions.map((version) => [version.id, version]));
  const sets = heads.map((head) => ancestorSet(head, byId));
  let common = new Set<string>(sets[0]);
  for (const set of sets.slice(1)) {
    common = new Set([...common].filter((id) => set.has(id)));
  }
  if (common.size === 0) return null;
  const candidates = [...common]
    .map((id) => byId.get(id))
    .filter((version): version is VersionRecord => Boolean(version));
  candidates.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return candidates[0] ?? null;
}

export function fileDeletedAtFromHeads(heads: VersionRecord[]): string | null {
  if (heads.length === 1 && heads[0]!.deleted) return heads[0]!.createdAt;
  return null;
}

export type DerivedFileState = 'active' | 'deleted' | 'conflict';

export function deriveFileState(heads: VersionRecord[]): DerivedFileState {
  if (heads.length === 0) return 'deleted';
  if (heads.length > 1) {
    if (heads.every((head) => head.deleted)) return 'deleted';
    // An edited version next to a deletion stays visible ("the edited version
    // is kept and the user is asked").
    if (heads.some((head) => head.deleted)) return 'conflict';
    if (heads.every((head) => head.contentHash === heads[0]!.contentHash) && heads[0]!.contentHash) {
      return 'active';
    }
    return 'conflict';
  }
  return heads[0]!.deleted ? 'deleted' : 'active';
}

export function singleHeadForFile(state: ProfileState, fileId: string): VersionRecord | null {
  const heads = headsForFile(state, fileId);
  return heads.length === 1 ? heads[0]! : null;
}

export interface PruneOptions {
  versionsToKeep: number;
}

/**
 * Choose old versions to remove. History is counted in 10-minute version
 * groups, so autosave within one window counts as one version. Current heads
 * and bases needed by an open conflict are never removed.
 */
export function selectVersionsToPrune(
  state: ProfileState,
  file: Pick<FileRecord, 'id' | 'itemId'>,
  versions: VersionRecord[],
  options: PruneOptions,
): VersionRecord[] {
  const keep = Math.max(1, options.versionsToKeep);
  if (versions.length === 0) return [];
  const byGroup = new Map<string, VersionRecord[]>();
  for (const version of versions) {
    const list = byGroup.get(version.versionGroupId) ?? [];
    list.push(version);
    byGroup.set(version.versionGroupId, list);
  }
  if (byGroup.size <= keep) return [];

  const groups = [...byGroup.entries()].map(([groupId, groupVersions]) => ({
    groupId,
    latest: groupVersions
      .map((version) => version.createdAt)
      .sort()
      .at(-1)!,
    windowStart: groupVersions[0]!.windowStart,
  }));
  groups.sort(
    (a, b) =>
      b.windowStart.localeCompare(a.windowStart) ||
      b.latest.localeCompare(a.latest) ||
      b.groupId.localeCompare(a.groupId),
  );
  const keptGroups = new Set(groups.slice(0, keep).map((group) => group.groupId));

  const heads = getHeads(versions);
  const pinned = new Set(heads.map((head) => head.id));
  if (heads.length > 1) {
    for (let i = 0; i < heads.length; i += 1) {
      for (let j = i + 1; j < heads.length; j += 1) {
        const base = findCommonBase(versions, [heads[i]!, heads[j]!]);
        if (base) pinned.add(base.id);
      }
    }
  }
  // In Sync mode keep a common starting version while more than one computer
  // still has a head branching from it.
  const item = state.items.find((entry) => entry.id === file.itemId);
  if (item?.mode === 'sync' && heads.length > 1) {
    const base = findCommonBase(versions, heads);
    if (base) pinned.add(base.id);
  }

  return versions.filter(
    (version) => !keptGroups.has(version.versionGroupId) && !pinned.has(version.id),
  );
}
