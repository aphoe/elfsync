import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_SETTINGS } from './constants';
import { randomId } from './crypto';
import type { ProfileState } from './types';

export class DiskFullError extends Error {
  readonly code = 'ENOSPC';

  constructor(message = 'The local disk is full') {
    super(message);
    this.name = 'DiskFullError';
  }
}

export function isDiskFullError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'ENOSPC' || code === 'EDQUOT';
}

export function createDefaultState(deviceName: string, now: Date): ProfileState {
  const nowIso = now.toISOString();
  const deviceId = randomId('dev', 8);
  return {
    format: 1,
    localDeviceId: deviceId,
    deviceName,
    settings: { ...DEFAULT_SETTINGS },
    vault: null,
    account: { signedIn: false },
    items: [],
    files: [],
    versions: [],
    devices: {
      [deviceId]: {
        id: deviceId,
        name: deviceName,
        createdAt: nowIso,
        lastSeen: nowIso,
        latestRecordNo: 0,
      },
    },
    removedItemIds: {},
    removedFileIds: {},
    removedVersionIds: {},
    knownRecords: {},
    nextRecordNo: 1,
    uploadQueue: [],
    activity: [],
    pausedGlobal: false,
    issues: {
      rootIssue: null,
      authLost: false,
      destinationFull: false,
      diskFull: false,
    },
    storageLocations: {},
    localHeadByFile: {},
    lastBackupAt: null,
    lastPollAt: null,
    lastReconcileAt: null,
    lastStaleNotifyAt: null,
    damageEvents: {},
    suppressMassDamageUntil: null,
    itemErrors: {},
    itemPauseReasons: {},
    oversizedFiles: {},
    lastSnapshotRecordNo: 0,
  };
}

function normalizeLoadedState(raw: ProfileState, deviceName: string, now: Date): ProfileState {
  const base = createDefaultState(deviceName, now);
  const state: ProfileState = {
    ...base,
    ...raw,
    settings: { ...base.settings, ...(raw.settings ?? {}) },
    account: { ...base.account, ...(raw.account ?? {}) },
    issues: { ...base.issues, ...(raw.issues ?? {}) },
    devices: raw.devices && Object.keys(raw.devices).length > 0 ? raw.devices : base.devices,
    items: raw.items ?? [],
    files: raw.files ?? [],
    versions: raw.versions ?? [],
    removedItemIds: raw.removedItemIds ?? {},
    removedFileIds: raw.removedFileIds ?? {},
    removedVersionIds: raw.removedVersionIds ?? {},
    knownRecords: raw.knownRecords ?? {},
    uploadQueue: raw.uploadQueue ?? [],
    activity: raw.activity ?? [],
    storageLocations: raw.storageLocations ?? {},
    localHeadByFile: raw.localHeadByFile ?? {},
    damageEvents: raw.damageEvents ?? {},
    itemErrors: raw.itemErrors ?? {},
    itemPauseReasons: raw.itemPauseReasons ?? {},
    oversizedFiles: raw.oversizedFiles ?? {},
  };
  // Never persist a recovery key in local state.
  if (state.vault) {
    state.vault = { ...state.vault, recoveryKey: undefined };
  }
  return state;
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 8 * (attempt + 1)));
    }
  }
  throw lastError;
}

export class ProfileStore {
  readonly profileDir: string;
  readonly statePath: string;
  readonly queueDir: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(profileDir: string) {
    this.profileDir = profileDir;
    this.statePath = path.join(profileDir, 'state.json');
    this.queueDir = path.join(profileDir, 'queue');
  }

  async load(deviceName: string, now: Date): Promise<ProfileState> {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw) as ProfileState;
      if (!parsed || parsed.format !== 1) {
        return createDefaultState(deviceName, now);
      }
      return normalizeLoadedState(parsed, deviceName, now);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'ENOENT') return createDefaultState(deviceName, now);
      throw error;
    }
  }

  async save(state: ProfileState): Promise<void> {
    const payload = `${JSON.stringify(
      {
        ...state,
        vault: state.vault ? { ...state.vault, recoveryKey: undefined } : null,
      },
      null,
      2,
    )}\n`;
    this.writeChain = this.writeChain.then(async () => {
      try {
        await mkdir(this.profileDir, { recursive: true });
        await mkdir(this.queueDir, { recursive: true });
        const temp = `${this.statePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
        await writeFile(temp, payload, 'utf8');
        await renameWithRetry(temp, this.statePath);
      } catch (error) {
        if (isDiskFullError(error)) throw new DiskFullError();
        throw error;
      }
    });
    await this.writeChain;
  }

  async writeBlob(fileName: string, bytes: Uint8Array): Promise<void> {
    try {
      await mkdir(this.queueDir, { recursive: true });
      const target = path.join(this.queueDir, fileName);
      const temp = `${target}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
      await writeFile(temp, bytes);
      await renameWithRetry(temp, target);
    } catch (error) {
      if (isDiskFullError(error)) throw new DiskFullError();
      throw error;
    }
  }

  async readBlob(fileName: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(path.join(this.queueDir, fileName)));
  }

  async deleteBlob(fileName: string | undefined): Promise<void> {
    if (!fileName) return;
    await rm(path.join(this.queueDir, fileName), { force: true }).catch(() => undefined);
  }

  blobPath(fileName: string): string {
    return path.join(this.queueDir, fileName);
  }
}
