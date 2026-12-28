import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_ROOT_NAME,
  README_BACKUP_TEXT,
  SOURCE_URL,
  APP_NAME,
  LICENSE_NAME,
} from './constants';
import {
  decodeBase64,
  encodeBase64,
  generateKey,
  hashContent,
  randomId,
  ready,
  utf8,
} from './crypto';
import { ObjectIntegrityError } from './objects';
import {
  decryptFileObject,
  decryptRecordObject,
  decryptSnapshotObject,
  encryptFileObject,
  encryptRecordObject,
  encryptSnapshotObject,
} from './objects';
import {
  createVault,
  changeVaultPassword,
  parseVaultDocument,
  rewrapVaultWithNewKey,
  unlockVaultWithPassword,
  unlockVaultWithRecoveryKey,
  vaultDocumentToJson,
  verifyVaultKey,
  VaultError,
  type VaultDocument,
} from './vault';
import {
  DEFAULT_IGNORE_RULES,
  createIgnoreMatcher,
  previewIgnore,
  type IgnorePreview,
} from './ignore';
import { isProbablyText, mergeText } from './merge';
import {
  conflictCopyRelativePath,
  currentObjectPath,
  deletedObjectPath,
  formatVersionStamp,
  historyObjectPath,
  normalizeRelativePath,
  originalAbsolutePath,
  remoteBaseForBackup,
  remoteBaseForSync,
  restoreDestination,
  suggestMappedRoot,
} from './paths';
import {
  applyRemoteOp,
  applyRemoteOps,
  fileDeletedAtFromHeads,
  findCommonBase,
  getHeads,
  headsForFile,
  selectVersionsToPrune,
  versionsForFile,
} from './records';
import { DiskFullError, isDiskFullError, ProfileStore } from './state';
import {
  asStorageError,
  moveStorageObject,
  StorageError,
  type RootInfo,
  type StorageAdapter,
  type StorageObject,
} from './storage/types';
import type {
  ActivityEvent,
  ActivityLevel,
  ActivityType,
  ConflictDetail,
  ConflictResolutionRequest,
  ConflictSummary,
  DeviceRecord,
  EngineSnapshot,
  FileRecord,
  ItemDetailView,
  ItemMode,
  ItemRecord,
  ItemStatus,
  ItemType,
  ItemView,
  LinkConflict,
  LinkSyncPlan,
  LinkSyncResult,
  LinkableSyncItem,
  NotifyEvent,
  ProcessingFileView,
  ProfileState,
  RemoteOp,
  RestoreBrowseEntry,
  RestoreIssue,
  RestoreRequest,
  RestoreRestored,
  RestoreSummary,
  Settings,
  UploadJob,
  VersionKind,
  VersionRecord,
  VersionView,
} from './types';
import { ItemWatcher } from './watcher';

export interface EngineTestHooks {
  onStage?: (stage: string, job?: UploadJob) => void | Promise<void>;
  beforeQueueWrite?: () => void | Promise<void>;
  beforeReadFile?: (absolutePath: string) => void | Promise<void>;
}

export interface EngineOptions {
  profileDir: string;
  storage: StorageAdapter;
  deviceId?: string;
  deviceName?: string;
  now?: () => Date;
  quietMs?: number;
  versionGroupMs?: number;
  deletedRetentionMs?: number;
  versionsToKeep?: number;
  syncPollMs?: number;
  reconcileIntervalMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  queueTickMs?: number;
  autoStartTimers?: boolean;
  kdfOverrides?: { opsLimit?: number; memLimitBytes?: number };
  rootName?: string;
  snapshotEvery?: number;
  testHooks?: EngineTestHooks;
}

interface AddItemOptions {
  mode?: ItemMode;
  ignoreRules?: string[];
  name?: string;
}

interface IngestRetry {
  attempts: number;
  timer: NodeJS.Timeout;
  lastError?: string;
}

const INTERNAL_TEMP_PREFIXES = ['.elfsync-tmp-', '.elfsync-restore-', '.elfsync-sync-'];
const MAX_ACTIVITY = 200;

function isLockedError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

export class ElfSyncEngine extends EventEmitter {
  readonly storage: StorageAdapter;
  readonly store: ProfileStore;
  private readonly options: EngineOptions;
  private readonly now: () => Date;
  private readonly quietMs: number;
  private readonly versionGroupMs: number;
  private readonly deletedRetentionMs: number;
  private readonly syncPollMs: number;
  private readonly reconcileIntervalMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly queueTickMs: number;
  private readonly autoStartTimers: boolean;
  private readonly kdfOverrides: { opsLimit?: number; memLimitBytes?: number };
  private rootName: string;
  private readonly snapshotEvery: number;
  private readonly testHooks: EngineTestHooks;

  private state!: ProfileState;
  private vaultDoc: VaultDocument | null = null;
  private vaultKey: Uint8Array | null = null;
  private watchers = new Map<string, ItemWatcher>();
  private fileDebounce = new Map<string, NodeJS.Timeout>();
  private reconcileDebounce = new Map<string, NodeJS.Timeout>();
  private ingestRetries = new Map<string, IngestRetry>();
  private timers: NodeJS.Timeout[] = [];
  private servicesStarted = false;
  private shuttingDown = false;
  private processing = false;
  private processLoopPromise: Promise<void> | null = null;
  private processAgain = false;
  private tickBusy = false;
  private pollBusy = false;
  private restoreInProgress = false;
  private rootStatus: 'ok' | 'trashed' | 'missing' | 'unknown' = 'unknown';

  constructor(options: EngineOptions) {
    super();
    this.options = options;
    this.storage = options.storage;
    this.store = new ProfileStore(options.profileDir);
    this.now = options.now ?? (() => new Date());
    this.quietMs = options.quietMs ?? 2000;
    this.versionGroupMs = options.versionGroupMs ?? 10 * 60 * 1000;
    this.deletedRetentionMs = options.deletedRetentionMs ?? 90 * 24 * 60 * 60 * 1000;
    this.syncPollMs = options.syncPollMs ?? 15_000;
    this.reconcileIntervalMs = options.reconcileIntervalMs ?? 60 * 60 * 1000;
    this.retryBaseMs = options.retryBaseMs ?? 1000;
    this.retryMaxMs = options.retryMaxMs ?? 60_000;
    this.queueTickMs = options.queueTickMs ?? 150;
    this.autoStartTimers = options.autoStartTimers ?? true;
    this.kdfOverrides = options.kdfOverrides ?? {};
    this.rootName = options.rootName ?? DEFAULT_ROOT_NAME;
    this.snapshotEvery = options.snapshotEvery ?? 10;
    this.testHooks = options.testHooks ?? {};
  }

  // ---------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------

  async init(): Promise<void> {
    await ready();
    const existed = existsSync(this.store.statePath);
    const loaded = await this.store.load(this.options.deviceName ?? 'computer', this.now());
    if (this.options.deviceId) {
      const oldId = loaded.localDeviceId;
      if (oldId !== this.options.deviceId) {
        loaded.localDeviceId = this.options.deviceId;
        delete loaded.devices[oldId];
      }
    }
    this.state = loaded;
    const device = this.state.devices[this.state.localDeviceId];
    if (!device) {
      this.state.devices[this.state.localDeviceId] = {
        id: this.state.localDeviceId,
        name: this.state.deviceName,
        createdAt: this.now().toISOString(),
        lastSeen: this.now().toISOString(),
        latestRecordNo: 0,
      };
    }
    if (this.state.vault) {
      this.vaultDoc = this.state.vault.document;
    }
    if (this.state.folderName) {
      this.rootName = this.state.folderName;
    }
    this.storage.setRootName?.(this.rootName);
    if (this.options.versionsToKeep !== undefined) {
      this.state.settings.versionsToKeep = this.options.versionsToKeep;
    }
    if (!existed) {
      await this.persist();
    }
    if (this.autoStartTimers) this.startTimers();
  }

  private startTimers(): void {
    if (this.timers.length > 0) return;
    const tickTimer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, this.queueTickMs);
    tickTimer.unref?.();
    const pollTimer = setInterval(() => {
      if (this.isUnlocked()) {
        void this.pollRemote().catch(() => undefined);
      }
    }, this.syncPollMs);
    pollTimer.unref?.();
    const reconcileTimer = setInterval(() => {
      if (this.isUnlocked()) {
        void this.reconcileAll().catch(() => undefined);
      }
    }, this.reconcileIntervalMs);
    reconcileTimer.unref?.();
    this.timers = [tickTimer, pollTimer, reconcileTimer];
  }

  private startServices(): void {
    if (this.servicesStarted) return;
    this.servicesStarted = true;
    if (this.autoStartTimers) this.startTimers();
    void this.startAllWatchers().catch(() => undefined);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    for (const timer of this.fileDebounce.values()) clearTimeout(timer);
    this.fileDebounce.clear();
    for (const timer of this.reconcileDebounce.values()) clearTimeout(timer);
    this.reconcileDebounce.clear();
    for (const retry of this.ingestRetries.values()) clearTimeout(retry.timer);
    this.ingestRetries.clear();
    await Promise.all([...this.watchers.values()].map((watcher) => watcher.close()));
    this.watchers.clear();
    if (this.processLoopPromise) {
      await this.processLoopPromise.catch(() => undefined);
    }
    this.lockInMemory();
    this.removeAllListeners();
  }

  private lockInMemory(): void {
    if (this.vaultKey) this.vaultKey.fill(0);
    this.vaultKey = null;
  }

  isUnlocked(): boolean {
    return Boolean(this.vaultKey);
  }

  getVaultDocument(): VaultDocument | null {
    return this.vaultDoc;
  }

  getRawState(): ProfileState {
    return this.state;
  }

  private isConfigured(): boolean {
    return Boolean(this.state?.vault && this.vaultDoc);
  }

  private requireUnlocked(): void {
    if (!this.vaultKey || !this.vaultDoc) {
      throw new Error('Vault is locked');
    }
  }

  // ---------------------------------------------------------------------
  // Persistence, activity, notifications
  // ---------------------------------------------------------------------

  private async persist(): Promise<void> {
    await this.store.save(this.state);
    this.emit('state');
  }

  private addActivity(
    type: ActivityType,
    level: ActivityLevel,
    message: string,
    extra: { itemId?: string; relativePath?: string } = {},
  ): ActivityEvent {
    const event: ActivityEvent = {
      id: randomId('act', 6),
      type,
      level,
      message,
      ...extra,
      at: this.now().toISOString(),
    };
    this.state.activity.push(event);
    if (this.state.activity.length > MAX_ACTIVITY) {
      this.state.activity.splice(0, this.state.activity.length - MAX_ACTIVITY);
    }
    return event;
  }

  private notify(event: NotifyEvent): void {
    this.emit('notify', event);
  }

  // ---------------------------------------------------------------------
  // Setup, unlock, password and vault key changes
  // ---------------------------------------------------------------------

  async setupNewVault(params: {
    password: string;
    clientId?: string;
    destination?: 'google-drive' | 'fake-drive';
    account?: { email?: string; name?: string };
    deviceName?: string;
    rootName?: string;
  }): Promise<{ recoveryKey: string; document: VaultDocument }> {
    await ready();
    if (params.deviceName) {
      this.state.deviceName = params.deviceName;
      if (this.state.devices[this.state.localDeviceId]) {
        this.state.devices[this.state.localDeviceId]!.name = params.deviceName;
      }
    }
    if (params.rootName && params.rootName.trim()) {
      this.rootName = params.rootName.trim();
      this.state.folderName = this.rootName;
      this.storage.setRootName?.(this.rootName);
    }
    const root = await this.storage.ensureRoot();
    this.rootStatus = 'ok';
    const destination =
      params.destination ?? (this.storage.kind === 'fake-drive' ? 'fake-drive' : 'google-drive');
    const creation = await createVault(params.password, {
      destination,
      clientId: params.clientId,
      now: this.now(),
      kdf: this.kdfOverrides,
    });
    this.vaultDoc = creation.document;
    this.vaultKey = creation.vaultKey;
    this.state.vault = { document: creation.document };
    if (params.account) {
      this.state.account = {
        signedIn: true,
        ...params.account,
      };
    } else if (destination === 'fake-drive') {
      this.state.account = { signedIn: true, name: 'Test Account', email: 'test@example.invalid' };
    }

    // README is plain instructions; vault.json contains only locked keys.
    await this.storage.put('README.txt', utf8(README_BACKUP_TEXT), { replace: true });
    await this.uploadVaultDocument(creation.document, root);

    this.addActivity('info', 'success', 'Encryption vault created');
    void root;
    await this.persist();
    this.startServices();
    await this.startAllWatchers();
    return { recoveryKey: creation.recoveryKey, document: creation.document };
  }

  private async uploadVaultDocument(doc: VaultDocument, root?: RootInfo): Promise<void> {
    await this.storage.ensureRoot();
    void root;
    const existing = (await this.storage.list()).filter((object) => object.path === 'vault.json');
    const bytes = utf8(vaultDocumentToJson(doc));
    // New vault file first, then permanently delete the old one(s). Drive does
    // not keep the old locked key as a revision of the new file.
    const created = await this.storage.put('vault.json', bytes);
    for (const old of existing) {
      if (old.id !== created.id) {
        await this.storage.delete(old.id).catch(() => undefined);
      }
    }
    this.state.vault = {
      document: doc,
      remoteStorageId: created.id,
    };
  }

  async loadVaultFromRemote(): Promise<VaultDocument> {
    const status = await this.storage.rootStatus();
    this.rootStatus = status;
    if (status !== 'ok') {
      if (status === 'missing') throw new StorageError('not_found', 'ElfSync folder was not found in Drive');
      throw new StorageError('not_found', 'ElfSync folder is in the Drive trash');
    }
    const listed = await this.storage.list();
    const vaultFiles = listed
      .filter((object) => object.path === 'vault.json')
      .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime) || b.id.localeCompare(a.id));
    if (vaultFiles.length === 0) {
      throw new StorageError('not_found', 'No vault.json was found in the ElfSync folder');
    }
    const bytes = await this.storage.get(vaultFiles[0]!.id);
    const doc = parseVaultDocument(new TextDecoder().decode(bytes));
    this.vaultDoc = doc;
    this.state.vault = {
      document: doc,
      remoteStorageId: vaultFiles[0]!.id,
    };
    await this.persist();
    return doc;
  }

  private async ensureVaultDocumentLoaded(): Promise<VaultDocument> {
    if (this.vaultDoc) return this.vaultDoc;
    if (this.state.vault) {
      this.vaultDoc = this.state.vault.document;
      return this.vaultDoc;
    }
    return this.loadVaultFromRemote();
  }

  async unlockWithPassword(password: string): Promise<void> {
    const doc = await this.ensureVaultDocumentLoaded();
    // Wrong password throws before any state, Drive or local write.
    const key = await unlockVaultWithPassword(doc, password);
    await this.afterUnlock(key, doc);
  }

  async unlockWithRecoveryKey(recoveryKey: string): Promise<void> {
    const doc = await this.ensureVaultDocumentLoaded();
    const key = await unlockVaultWithRecoveryKey(doc, recoveryKey);
    await this.afterUnlock(key, doc);
  }

  /** Unlock using the vault key remembered by the main process in safeStorage. */
  async unlockWithStoredKey(keyBase64: string): Promise<void> {
    const doc = await this.ensureVaultDocumentLoaded();
    await ready();
    let key: Uint8Array;
    try {
      key = decodeBase64(keyBase64);
    } catch {
      throw new VaultError('wrong_password', 'Stored vault key is invalid');
    }
    if (key.length !== 32 || !verifyVaultKey(doc, key)) {
      throw new VaultError('wrong_password', 'Stored vault key does not unlock this vault');
    }
    await this.afterUnlock(key, doc);
  }

  /** Main process only: used to save the key with Electron safeStorage; never sent to the renderer. */
  getVaultKeyBase64ForMain(): string | null {
    return this.vaultKey ? encodeBase64(this.vaultKey) : null;
  }

  async verifyPassword(password: string): Promise<boolean> {
    const doc = await this.ensureVaultDocumentLoaded();
    try {
      await unlockVaultWithPassword(doc, password);
      return true;
    } catch {
      return false;
    }
  }

  async setAccount(account: { signedIn: boolean; email?: string; name?: string }): Promise<void> {
    this.state.account = { ...account };
    await this.persist();
  }

  private async afterUnlock(key: Uint8Array, doc: VaultDocument): Promise<void> {
    this.vaultKey = key;
    this.vaultDoc = doc;
    this.state.vault = {
      document: doc,
      remoteStorageId: this.state.vault?.remoteStorageId,
    };
    try {
      const status = await this.storage.rootStatus();
      this.rootStatus = status;
      if (status === 'ok') {
        this.state.issues.rootIssue = null;
        await this.refreshRemoteStateOnUnlock();
      } else {
        this.handleRootIssue(status);
      }
    } catch (error) {
      const storageError = asStorageError(error);
      if (storageError.kind === 'offline' || storageError.kind === 'rate_limited') {
        this.rootStatus = 'unknown';
        this.addActivity('retry', 'warn', 'Offline: will check the backup destination when connected');
      } else if (storageError.kind === 'unauthorized') {
        this.state.issues.authLost = true;
        this.notify({
          kind: 'auth_lost',
          title: 'ElfSync needs Google access',
          body: 'Sign in again to keep backing up. Queued changes are kept.',
        });
      } else {
        this.addActivity('error', 'error', `Could not check the backup destination: ${storageError.kind}`);
      }
    }
    await this.persist();
    this.startServices();
    void this.processQueue().catch(() => undefined);
  }

  private async refreshRemoteStateOnUnlock(): Promise<void> {
    const hasLocalIndex =
      Object.keys(this.state.knownRecords).length > 0 ||
      this.state.items.length > 0 ||
      this.state.files.length > 0;
    if (!hasLocalIndex) {
      await this.rebuildRemoteStateFromDrive();
    } else {
      await this.pollRemote({ skipRootCheck: true });
    }
    await this.reconcileSyncFiles();
  }

  async lock(): Promise<void> {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    await Promise.all([...this.watchers.values()].map((watcher) => watcher.close()));
    this.watchers.clear();
    this.servicesStarted = false;
    this.lockInMemory();
    this.emit('state');
  }

  async changePassword(newPassword: string): Promise<VaultDocument> {
    this.requireUnlocked();
    const doc = this.vaultDoc!;
    const next = await changeVaultPassword(doc, this.vaultKey!, newPassword, {
      kdf: this.kdfOverrides,
      clientId: doc.clientId,
    });
    await this.uploadVaultDocument(next);
    this.vaultDoc = next;
    this.addActivity('info', 'success', 'Password changed; files do not need re-uploading');
    await this.persist();
    return next;
  }

  async replaceVaultKey(newPassword: string): Promise<{ recoveryKey: string; document: VaultDocument }> {
    this.requireUnlocked();
    const oldKey = this.vaultKey!;
    const oldDoc = this.vaultDoc!;
    const newKey = generateKey();
    const { document: newDoc, recoveryKey } = await rewrapVaultWithNewKey(
      oldDoc,
      newKey,
      newPassword,
      { kdf: this.kdfOverrides },
    );

    const oldObjectsToDelete: string[] = [];
    const oldStorageIds = new Set<string>();

    // Re-encrypt every content object with the new vault key and a new object ID.
    for (const version of [...this.state.versions]) {
      if (!version.storageId || !version.objectId || version.deleted) continue;
      const location = this.state.storageLocations[version.id] ?? {
        storageId: version.storageId,
        path: version.objectPath ?? '',
      };
      oldStorageIds.add(version.storageId);
      try {
        const bytes = await this.storage.get(version.storageId);
        const { content } = decryptFileObject(oldKey, bytes, {
          objectId: version.objectId,
          path: version.objectPath ?? location.path,
        });
        const newObjectId = randomId('obj');
        const newPath =
          version.objectPath ??
          (location.path || currentObjectPath(this.getItemOrThrow(version.itemId), this.getFileOrThrow(version.fileId).relativePath));
        const encrypted = encryptFileObject(newKey, {
          objectId: newObjectId,
          path: newPath,
          content,
          modifiedTime: version.modifiedTime,
        });
        const put = await this.storage.put(location.path || newPath, encrypted);
        oldObjectsToDelete.push(version.storageId);
        version.objectId = newObjectId;
        version.storageId = put.id;
        version.objectPath = newPath;
        this.state.storageLocations[version.id] = { storageId: put.id, path: put.path };
      } catch (error) {
        if (error instanceof ObjectIntegrityError) {
          throw new Error(`Could not re-encrypt a version: ${error.code}`);
        }
        throw error;
      }
    }

    // Old records and snapshots are encrypted with the compromised key; replace
    // them with a fresh baseline generated under the new key.
    const allRemote = await this.storage.list();
    const oldRecordsAndSnapshots = allRemote
      .filter((object) => object.path.startsWith('records/') || object.path.startsWith('snapshots/'))
      .map((object) => object.id);

    const localDevice = this.localDevice();
    const recordNo = Math.max(this.state.nextRecordNo, localDevice.latestRecordNo + 1);
    const createdAt = this.now().toISOString();
    localDevice.lastSeen = createdAt;
    localDevice.latestRecordNo = recordNo;
    this.state.devices[localDevice.id] = localDevice;
    this.state.knownRecords = {};
    this.state.removedItemIds = {};
    this.state.removedFileIds = {};
    this.state.removedVersionIds = {};
    this.state.nextRecordNo = recordNo + 1;

    const ops: RemoteOp[] = [];
    for (const item of this.state.items) ops.push({ type: 'upsertItem', item });
    for (const file of this.state.files) ops.push({ type: 'upsertFile', file });
    for (const version of this.state.versions) ops.push({ type: 'upsertVersion', version });
    for (const device of Object.values(this.state.devices)) ops.push({ type: 'upsertDevice', device });

    const recordObjectId = `rec_${localDevice.id}_${recordNo}`;
    const recordPath = `records/${localDevice.id}/${String(recordNo).padStart(6, '0')}.json.enc`;
    const recordBytes = encryptRecordObject(newKey, {
      objectId: recordObjectId,
      path: recordPath,
      deviceId: localDevice.id,
      recordNo,
      createdAt,
      ops,
    });
    const recordObject = await this.storage.put(recordPath, recordBytes);
    this.state.knownRecords[recordPath] = {
      deviceId: localDevice.id,
      recordNo,
      createdAt,
      storageId: recordObject.id,
      path: recordPath,
    };
    await this.writeSnapshotWithKey(newKey, newDoc, recordNo);

    // Replace vault.json (new file, then delete every old locked vault).
    await this.uploadVaultDocument(newDoc);
    this.vaultKey!.fill(0);
    this.vaultKey = newKey;
    this.vaultDoc = newDoc;

    // Permanently delete old content, records and snapshots.
    const deleteIds = new Set<string>([...oldRecordsAndSnapshots, ...oldObjectsToDelete]);
    for (const id of deleteIds) {
      if (oldStorageIds.has(id)) continue;
      await this.storage.delete(id).catch(() => undefined);
    }
    // Delete old content objects that are no longer referenced.
    for (const oldId of oldStorageIds) {
      const stillUsed = this.state.versions.some((version) => version.storageId === oldId);
      if (!stillUsed) await this.storage.delete(oldId).catch(() => undefined);
    }

    this.addActivity('info', 'success', 'Vault key replaced; backup re-encrypted and uploaded');
    await this.persist();
    return { recoveryKey, document: newDoc };
  }

  // ---------------------------------------------------------------------
  // Items and reconciliation
  // ---------------------------------------------------------------------

  private getItemOrThrow(itemId: string): ItemRecord {
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (!item) throw new Error('Protected item was not found');
    return item;
  }

  private getFileOrThrow(fileId: string): FileRecord {
    const file = this.state.files.find((entry) => entry.id === fileId);
    if (!file) throw new Error('Backed-up file was not found');
    return file;
  }

  private localDevice(): DeviceRecord {
    let device = this.state.devices[this.state.localDeviceId];
    if (!device) {
      const nowIso = this.now().toISOString();
      device = {
        id: this.state.localDeviceId,
        name: this.state.deviceName,
        createdAt: nowIso,
        lastSeen: nowIso,
        latestRecordNo: 0,
      };
      this.state.devices[device.id] = device;
    }
    return device;
  }

  async addItem(localPathInput: string, options: AddItemOptions = {}): Promise<ItemRecord> {
    this.requireUnlocked();
    const localPath = path.resolve(localPathInput);
    let stats;
    try {
      stats = await lstat(localPath);
    } catch {
      throw new Error('That file or folder does not exist');
    }
    if (stats.isSymbolicLink()) {
      throw new Error('Links to other folders are not followed');
    }
    if (!stats.isDirectory() && !stats.isFile()) {
      throw new Error('Choose a file or folder to protect');
    }
    const type: ItemType = stats.isDirectory() ? 'folder' : 'file';
    const mode: ItemMode = options.mode ?? 'backup';
    const name = options.name ?? (type === 'file' ? path.basename(localPath) : path.basename(localPath));
    const rootDir = type === 'folder' ? localPath : path.dirname(localPath);
    const device = this.localDevice();

    const duplicate = this.state.items.find(
      (item) =>
        item.active &&
        item.localPaths[this.state.localDeviceId] &&
        path.resolve(item.localPaths[this.state.localDeviceId]!) === localPath,
    );
    if (duplicate) {
      throw new Error('That file or folder is already protected');
    }

    let remoteBase: string;
    if (mode === 'sync') {
      const sameName = this.state.items.some((item) => item.remoteBase.startsWith('Synced/') && item.remoteBase === remoteBaseForSync(name));
      remoteBase = sameName ? remoteBaseForSync(name, randomId('', 3).replace('_', '')) : remoteBaseForSync(name);
    } else {
      remoteBase = remoteBaseForBackup(device.name, rootDir);
    }

    const nowIso = this.now().toISOString();
    const ignoreRules =
      type === 'folder' ? [...(options.ignoreRules ?? DEFAULT_IGNORE_RULES)] : [];
    const item: ItemRecord = {
      id: randomId('item'),
      type,
      name,
      mode,
      ownerDeviceId: device.id,
      remoteBase,
      originalRoot: rootDir,
      localPaths: { [this.state.localDeviceId]: localPath },
      ignoreRules,
      active: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    applyRemoteOp(this.state, { type: 'upsertItem', item });
    this.enqueueRecordJob(item.id, [{ type: 'upsertItem', item }]);
    await this.persist();
    await this.startWatcherForItem(item);
    await this.reconcileItem(item.id);
    await this.processQueue().catch(() => undefined);
    return item;
  }

  async stopProtecting(
    itemId: string,
    options: { keepBackup?: boolean } = {},
  ): Promise<void> {
    this.requireUnlocked();
    const keepBackup = options.keepBackup ?? true;
    const item = this.getItemOrThrow(itemId);
    await this.closeWatcher(itemId);
    const nowIso = this.now().toISOString();
    if (keepBackup) {
      if (item.mode === 'sync') {
        // Stop this computer's link; other linked computers keep using the item.
        const next: ItemRecord = {
          ...item,
          localPaths: Object.fromEntries(
            Object.entries(item.localPaths).filter(([deviceId]) => deviceId !== this.state.localDeviceId),
          ),
          updatedAt: nowIso,
        };
        applyRemoteOp(this.state, { type: 'upsertItem', item: next });
        this.enqueueRecordJob(itemId, [{ type: 'upsertItem', item: next }]);
      } else {
        const next: ItemRecord = { ...item, active: false, updatedAt: nowIso };
        applyRemoteOp(this.state, { type: 'upsertItem', item: next });
        this.enqueueRecordJob(itemId, [{ type: 'upsertItem', item: next }]);
      }
      this.addActivity('info', 'info', `Stopped protecting ${item.name}; existing backup kept`, { itemId });
      await this.persist();
      await this.processQueue().catch(() => undefined);
      return;
    }

    // Remove backup: remove this item's files, versions and stored objects.
    const ops: RemoteOp[] = [];
    const itemFiles = this.state.files.filter((file) => file.itemId === itemId);
    const removeStorageIds: string[] = [];
    for (const version of this.state.versions.filter((entry) => entry.itemId === itemId)) {
      if (version.storageId) removeStorageIds.push(version.storageId);
      ops.push({ type: 'removeVersion', versionId: version.id, at: nowIso });
    }
    for (const file of itemFiles) ops.push({ type: 'removeFile', fileId: file.id, at: nowIso });
    ops.push({ type: 'removeItem', itemId, at: nowIso });
    for (const op of ops) applyRemoteOp(this.state, op);
    this.enqueueRecordJob(itemId, ops);
    this.addActivity('info', 'warn', `Stopped protecting ${item.name} and removed its backup`, { itemId });
    await this.persist();
    await this.processQueue().catch(() => undefined);
    for (const storageId of removeStorageIds) {
      await this.storage.delete(storageId).catch(() => undefined);
    }
  }

  async setItemMode(itemId: string, mode: ItemMode): Promise<void> {
    this.requireUnlocked();
    const item = this.getItemOrThrow(itemId);
    if (item.mode === mode) return;
    const nowIso = this.now().toISOString();
    const next: ItemRecord = { ...item, mode, updatedAt: nowIso };
    applyRemoteOp(this.state, { type: 'upsertItem', item: next });
    this.enqueueRecordJob(itemId, [{ type: 'upsertItem', item: next }]);
    this.addActivity('info', 'info', `Changed ${item.name} to ${mode === 'sync' ? 'Sync' : 'Backup'} mode`, { itemId });
    await this.persist();
    await this.processQueue().catch(() => undefined);
  }

  async setIgnoreRules(itemId: string, rules: string[]): Promise<void> {
    this.requireUnlocked();
    const item = this.getItemOrThrow(itemId);
    const next: ItemRecord = {
      ...item,
      ignoreRules: rules.flatMap((rule) => rule.split(/\r?\n/)),
      updatedAt: this.now().toISOString(),
    };
    applyRemoteOp(this.state, { type: 'upsertItem', item: next });
    this.enqueueRecordJob(itemId, [{ type: 'upsertItem', item: next }]);
    await this.persist();
    await this.processQueue().catch(() => undefined);
  }

  async previewIgnoreRules(itemId: string, rules?: string[]): Promise<IgnorePreview> {
    this.requireUnlocked();
    const item = this.getItemOrThrow(itemId);
    const localPath = item.localPaths[this.state.localDeviceId];
    if (!localPath) throw new Error('This item has no local path on this computer');
    const rootDir = item.type === 'folder' ? localPath : path.dirname(localPath);
    return previewIgnore(rootDir, rules ?? item.ignoreRules);
  }

  pause(): void {
    this.state.pausedGlobal = true;
    this.addActivity('pause', 'info', 'Backups paused');
    void this.persist();
  }

  resume(): void {
    this.state.pausedGlobal = false;
    this.state.issues.diskFull = false;
    this.addActivity('info', 'info', 'Backups resumed');
    void this.persist().then(() => this.processQueue().catch(() => undefined));
  }

  async pauseItem(itemId: string, reason = 'paused'): Promise<void> {
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (!item) return;
    this.state.itemPauseReasons[itemId] = reason;
    await this.closeWatcher(itemId);
    this.addActivity('pause', 'warn', `Paused ${item.name}`, { itemId });
    await this.persist();
  }

  async resumeItem(itemId: string): Promise<void> {
    this.requireUnlocked();
    const item = this.getItemOrThrow(itemId);
    const previousReason = this.state.itemPauseReasons[itemId];
    delete this.state.itemPauseReasons[itemId];
    delete this.state.itemErrors[itemId];
    this.state.damageEvents[itemId] = [];
    if (previousReason === 'mass_change') {
      // The user reviewed the mass change and chose to continue; allow this
      // pass to upload the waited changes without immediately pausing again.
      this.state.suppressMassDamageUntil = new Date(
        this.now().getTime() + this.state.settings.massDamageWindowMinutes * 60 * 1000,
      ).toISOString();
    }
    await this.persist();
    await this.startWatcherForItem(item);
    await this.reconcileItem(itemId);
    await this.processQueue().catch(() => undefined);
  }

  async backupNow(): Promise<void> {
    this.requireUnlocked();
    const nowIso = this.now().toISOString();
    this.state.issues.destinationFull = false;
    for (const job of this.state.uploadQueue) {
      if (job.nextRetryAt) job.nextRetryAt = nowIso;
    }
    try {
      await this.reconcileAll();
    } catch (error) {
      this.handleUnexpectedError(error, 'Could not scan protected items');
    }
    await this.processQueue().catch((error) => {
      this.handleUnexpectedError(error, 'Could not process the upload queue');
    });
    try {
      await this.pollRemote();
    } catch (error) {
      this.handleUnexpectedError(error, 'Could not check for changes from other computers');
    }
  }

  private handleUnexpectedError(error: unknown, context: string): void {
    if (error instanceof DiskFullError || isDiskFullError(error)) {
      this.handleDiskFull();
      return;
    }
    const storageError = asStorageError(error);
    this.addActivity('error', 'error', `${context}: ${storageError.kind}`);
  }

  private async startAllWatchers(): Promise<void> {
    for (const item of this.state.items) {
      if (item.active && item.localPaths[this.state.localDeviceId]) {
        await this.startWatcherForItem(item);
      }
    }
  }

  private async startWatcherForItem(item: ItemRecord): Promise<void> {
    const localPath = item.localPaths[this.state.localDeviceId];
    if (!localPath || !item.active) return;
    await this.closeWatcher(item.id);
    const watcher = new ItemWatcher(item, localPath, {
      onFileEvent: (itemId, relativePath) => {
        if (shuttingDownOrTemp(this.shuttingDown, relativePath)) return;
        this.scheduleFileEvent(itemId, relativePath);
      },
      onItemReconcile: (itemId) => this.scheduleReconcile(itemId),
      onRootMissing: (itemId) => {
        void this.handleLocalRootMissing(itemId);
      },
      onWatcherError: (itemId, error) => {
        const message = error instanceof Error ? error.message : 'Watcher error';
        this.addActivity('error', 'warn', `File watcher issue: ${message}`, { itemId });
        void this.persist();
      },
    });
    try {
      await watcher.start();
      this.watchers.set(item.id, watcher);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not watch item';
      this.addActivity('error', 'error', `Could not watch ${item.name}: ${message}`, { itemId: item.id });
    }
  }

  private async closeWatcher(itemId: string): Promise<void> {
    const watcher = this.watchers.get(itemId);
    this.watchers.delete(itemId);
    if (watcher) await watcher.close().catch(() => undefined);
    for (const [key, timer] of this.fileDebounce.entries()) {
      if (key.startsWith(`${itemId}\0`)) {
        clearTimeout(timer);
        this.fileDebounce.delete(key);
      }
    }
    const reconcileTimer = this.reconcileDebounce.get(itemId);
    if (reconcileTimer) {
      clearTimeout(reconcileTimer);
      this.reconcileDebounce.delete(itemId);
    }
  }

  private scheduleFileEvent(itemId: string, relativePath: string): void {
    const key = `${itemId}\0${relativePath}`;
    const existing = this.fileDebounce.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.fileDebounce.delete(key);
      void this.handleWatcherFile(itemId, relativePath).catch((error) => {
        this.handleUnexpectedError(error, 'Could not process a file change');
      });
    }, this.quietMs);
    timer.unref?.();
    this.fileDebounce.set(key, timer);
  }

  private scheduleReconcile(itemId: string): void {
    const existing = this.reconcileDebounce.get(itemId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.reconcileDebounce.delete(itemId);
      void this.reconcileItem(itemId)
        .then(() => this.processQueue())
        .catch((error) => this.handleUnexpectedError(error, 'Could not reconcile a protected item'));
    }, this.quietMs);
    timer.unref?.();
    this.reconcileDebounce.set(itemId, timer);
  }

  private async handleLocalRootMissing(itemId: string): Promise<void> {
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (!item) return;
    this.state.itemPauseReasons[itemId] = 'missing_root';
    await this.closeWatcher(itemId);
    this.addActivity(
      'error',
      'error',
      `${item.name} is missing (is the drive unplugged?). Nothing was deleted from the backup.`,
      { itemId },
    );
    this.notify({
      kind: 'root_issue',
      title: `${item.name} is missing`,
      body: 'ElfSync paused this item and did not delete anything. Reconnect the drive, then resume.',
    });
    await this.persist();
  }

  private async handleWatcherFile(itemId: string, relativePath: string): Promise<void> {
    if (this.restoreInProgress || !this.isUnlocked()) return;
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (!item || !item.active) return;
    const pauseReason = this.state.itemPauseReasons[itemId];
    if (pauseReason) return;
    const normalized = normalizeRelativePath(relativePath);
    const retryKey = `${itemId}\0${normalized}`;
    const retryBefore = this.ingestRetries.get(retryKey);
    await this.ingestRelativePath(item, normalized, { fromWatcher: true });
    const retryAfter = this.ingestRetries.get(retryKey);
    if (retryBefore && retryAfter === retryBefore) {
      // The retry succeeded this time.
      clearTimeout(retryAfter.timer);
      this.ingestRetries.delete(retryKey);
      if (this.state.itemErrors[itemId]?.includes('locked')) {
        delete this.state.itemErrors[itemId];
        await this.persist();
      }
    }
    if (this.autoStartTimers) void this.processQueue().catch(() => undefined);
  }

  private async scanFolder(
    rootDir: string,
    ignoreRules: string[],
  ): Promise<Map<string, { absolute: string; size: number; modifiedTime: string }>> {
    const isIgnored = createIgnoreMatcher(ignoreRules);
    const found = new Map<string, { absolute: string; size: number; modifiedTime: string }>();
    const walk = async (relativeDir: string): Promise<void> => {
      const absoluteDir = relativeDir ? path.join(rootDir, ...relativeDir.split('/')) : rootDir;
      let entries;
      try {
        entries = await readdir(absoluteDir, { withFileTypes: true });
      } catch (error) {
        if (isLockedError(error)) throw error;
        return;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink() || entry.name.startsWith(INTERNAL_TEMP_PREFIXES[0]!)) continue;
        if (INTERNAL_TEMP_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue;
        const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        const absolute = path.join(absoluteDir, entry.name);
        let entryStats;
        try {
          entryStats = await lstat(absolute);
        } catch (error) {
          if (isLockedError(error)) throw error;
          continue;
        }
        if (entryStats.isSymbolicLink()) continue;
        if (entryStats.isDirectory()) {
          if (isIgnored(`${relative}/`)) continue;
          await walk(relative);
        } else if (entryStats.isFile()) {
          if (isIgnored(relative)) continue;
          found.set(relative, {
            absolute,
            size: entryStats.size,
            modifiedTime: entryStats.mtime.toISOString(),
          });
        }
      }
    };
    await walk('');
    return found;
  }

  async reconcileAll(): Promise<void> {
    if (!this.isUnlocked() || this.restoreInProgress) return;
    // Never drop overlapping scans: explicit callers (backupNow, tests, UI)
    // must wait for their pass instead of returning while a tick scan is busy.
    await this.withKeyLock('@reconcile-all', async () => {
      if (!this.isUnlocked() || this.restoreInProgress) return;
      await this.purgeExpiredDeleted();
      for (const item of [...this.state.items]) {
        if (!item.active || !item.localPaths[this.state.localDeviceId]) continue;
        if (this.state.itemPauseReasons[item.id]) continue;
        await this.reconcileItem(item.id);
      }
      this.state.lastReconcileAt = this.now().toISOString();
      await this.persist();
    });
  }

  async reconcileItem(itemId: string): Promise<void> {
    if (!this.isUnlocked() || this.restoreInProgress) return;
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (!item || !item.active) return;
    if (this.state.itemPauseReasons[itemId]) return;
    const localPath = item.localPaths[this.state.localDeviceId];
    if (!localPath) return;

    if (item.type === 'file') {
      const rootDir = path.dirname(localPath);
      let rootStats;
      try {
        rootStats = await lstat(rootDir);
      } catch (error) {
        if (isLockedError(error)) {
          await this.scheduleLockedRetry(item, path.basename(localPath), error);
          return;
        }
        await this.handleLocalRootMissing(itemId);
        return;
      }
      if (!rootStats.isDirectory()) {
        await this.handleLocalRootMissing(itemId);
        return;
      }
      let fileStats;
      try {
        fileStats = await lstat(localPath);
      } catch (error) {
        if (isLockedError(error)) {
          await this.scheduleLockedRetry(item, path.basename(localPath), error);
          return;
        }
        fileStats = null;
      }
      const relativePath = path.basename(localPath);
      const found = new Map<string, { absolute: string; size: number; modifiedTime: string }>();
      if (fileStats && !fileStats.isSymbolicLink() && fileStats.isFile()) {
        found.set(relativePath, {
          absolute: localPath,
          size: fileStats.size,
          modifiedTime: fileStats.mtime.toISOString(),
        });
      } else if (fileStats && (fileStats.isDirectory() || fileStats.isSymbolicLink())) {
        return;
      }
      await this.reconcileScannedFiles(item, found);
      return;
    }

    let rootStats;
    try {
      rootStats = await lstat(localPath);
    } catch (error) {
      if (isLockedError(error)) {
        await this.scheduleLockedRetry(item, '', error);
        return;
      }
      await this.handleLocalRootMissing(itemId);
      return;
    }
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
      await this.handleLocalRootMissing(itemId);
      return;
    }
    let found;
    try {
      found = await this.scanFolder(localPath, item.ignoreRules);
    } catch (error) {
      if (isLockedError(error)) {
        await this.scheduleLockedRetry(item, '', error);
        return;
      }
      throw error;
    }
    await this.reconcileScannedFiles(item, found);
  }

  private async reconcileScannedFiles(
    item: ItemRecord,
    found: Map<string, { absolute: string; size: number; modifiedTime: string }>,
  ): Promise<void> {
    const nowMs = this.now().getTime();
    const nowIso = this.now().toISOString();
    const existingFiles = this.state.files.filter((file) => file.itemId === item.id);
    const existingByRel = new Map(existingFiles.map((file) => [file.relativePath, file]));
    const planned: Array<
      | { kind: 'upsert'; relativePath: string; absolute: string; size: number; modifiedTime: string }
      | { kind: 'delete'; relativePath: string; file: FileRecord }
    > = [];
    const oversized = new Set<string>();

    for (const [relativePath, info] of found) {
      if (info.size > this.state.settings.maxFileSizeBytes) {
        oversized.add(relativePath);
        continue;
      }
      const file = existingByRel.get(relativePath);
      if (!file) {
        planned.push({ kind: 'upsert', relativePath, ...info });
        continue;
      }
      const heads = headsForFile(this.state, file.id);
      if (heads.length > 1) continue; // open conflict: keep the local copy in place
      const head = heads[0] ?? null;
      try {
        if (this.testHooks.beforeReadFile) await this.testHooks.beforeReadFile(info.absolute);
        const content = new Uint8Array(await readFile(info.absolute));
        const hash = hashContent(content);
        if (head && !head.deleted && head.contentHash === hash) continue;
        planned.push({ kind: 'upsert', relativePath, ...info });
      } catch (error) {
        if (isLockedError(error)) {
          await this.scheduleLockedRetry(item, relativePath, error);
          continue;
        }
        throw error;
      }
    }

    // A newly seen file that vanished before its first upload was committed
    // should not leave a queued upload behind.
    const orphanNewJobs = this.state.uploadQueue.filter((job) => {
      if (job.kind !== 'upsert-version' || job.itemId !== item.id || !job.newFile) return false;
      if (this.state.files.some((entry) => entry.id === job.newFile!.id)) return false;
      return !found.has(job.newFile.relativePath);
    });
    await this.cancelPendingJobs(orphanNewJobs);

    for (const file of existingFiles) {
      if (found.has(file.relativePath)) continue;
      if (this.state.removedFileIds[file.id]) continue;
      const heads = headsForFile(this.state, file.id);
      if (heads.length === 0 || heads.every((head) => head.deleted)) continue;
      if (heads.length > 1) continue; // conflict: do not delete the kept copy
      planned.push({ kind: 'delete', relativePath: file.relativePath, file });
    }

    this.state.oversizedFiles[item.id] = [...oversized].sort();
    if (oversized.size > 0) {
      this.state.itemErrors[item.id] = `${oversized.size} file(s) exceed the ${formatBytes(
        this.state.settings.maxFileSizeBytes,
      )} limit`;
      this.addActivity(
        'error',
        'warn',
        `${item.name}: ${oversized.size} file(s) are larger than the ${formatBytes(
          this.state.settings.maxFileSizeBytes,
        )} limit and were flagged, not silently skipped`,
        { itemId: item.id },
      );
      this.notify({
        kind: 'locked_file',
        title: 'Files exceed the size limit',
        body: `${item.name} has ${oversized.size} file(s) larger than ${formatBytes(
          this.state.settings.maxFileSizeBytes,
        )}. Raise the limit in Settings to include them.`,
      });
    } else if (this.state.itemErrors[item.id]?.includes('exceed the')) {
      delete this.state.itemErrors[item.id];
    }

    if (planned.length === 0) {
      await this.persist();
      return;
    }

    if (this.state.suppressMassDamageUntil && this.state.suppressMassDamageUntil > nowIso) {
      // A user-requested restore is finishing; do not treat it as mass damage.
    } else if (planned.length > 0) {
      // Only changes to files that were already protected count as damage;
      // adding a folder with many existing files is a first backup, not damage.
      const damagedFileIds = planned
        .map((entry) =>
          entry.kind === 'delete'
            ? entry.file.id
            : existingByRel.get(entry.relativePath)?.id ?? null,
        )
        .filter((id): id is string => Boolean(id));
      const damaged = damagedFileIds.length > 0
        ? this.recordDamageEvents(item.id, damagedFileIds, nowMs)
        : 0;
      const totalFiles = Math.max(
        1,
        new Set([
          ...existingFiles
            .filter((file) => {
              const heads = headsForFile(this.state, file.id);
              return heads.length === 0 || heads.some((head) => !head.deleted);
            })
            .map((file) => file.id),
          ...found.keys(),
        ]).size,
      );
      if (
        damaged > this.state.settings.massDamageMinFiles &&
        damaged / totalFiles > this.state.settings.massDamageRatio
      ) {
        this.state.itemPauseReasons[item.id] = 'mass_change';
        await this.closeWatcher(item.id);
        await this.cancelJobsForItem(item.id, 'mass_change');
        this.addActivity(
          'pause',
          'error',
          `${item.name}: more than ${this.state.settings.massDamageMinFiles} files and over ${Math.round(
            this.state.settings.massDamageRatio * 100,
          )}% changed or vanished in ${this.state.settings.massDamageWindowMinutes} minutes. Paused for your review.`,
          { itemId: item.id },
        );
        this.notify({
          kind: 'mass_change',
          title: `${item.name} was paused to protect your backup`,
          body: 'A large number of files changed or vanished at once. Check the folder, then resume.',
        });
        await this.persist();
        return;
      }
    }

    for (const entry of planned) {
      if (entry.kind === 'upsert') {
        await this.ingestFile(item, entry.relativePath, entry.absolute, {
          size: entry.size,
          modifiedTime: entry.modifiedTime,
        });
      } else {
        await this.enqueueDeletion(item, entry.file);
      }
    }
    await this.persist();
  }

  private recordDamageEvents(itemId: string, fileIds: string[], nowMs: number): number {
    const windowMs = this.state.settings.massDamageWindowMinutes * 60 * 1000;
    const cutoff = nowMs - windowMs;
    const existing = (this.state.damageEvents[itemId] ?? []).filter(
      (event) => new Date(event.at).getTime() >= cutoff,
    );
    const seen = new Set(existing.map((event) => event.fileId));
    for (const fileId of fileIds) {
      if (seen.has(fileId)) continue;
      seen.add(fileId);
      existing.push({ fileId, at: new Date(nowMs).toISOString() });
    }
    this.state.damageEvents[itemId] = existing;
    return seen.size;
  }

  private async cancelJobsForItem(itemId: string, reason?: string): Promise<void> {
    const remaining: UploadJob[] = [];
    for (const job of this.state.uploadQueue) {
      if (job.itemId === itemId) {
        await this.store.deleteBlob(job.blobFile);
      } else {
        remaining.push(job);
      }
    }
    this.state.uploadQueue = remaining;
    if (reason) this.state.itemPauseReasons[itemId] = reason;
  }

  private async scheduleLockedRetry(
    item: ItemRecord,
    relativePath: string,
    error: unknown,
  ): Promise<void> {
    const key = `${item.id}\0${relativePath}`;
    const existing = this.ingestRetries.get(key);
    if (existing) clearTimeout(existing.timer);
    const attempts = (existing?.attempts ?? 0) + 1;
    const maxAttempts = 3;
    const message = error instanceof Error ? error.message : 'File is locked';
    if (attempts > maxAttempts) {
      this.state.itemErrors[item.id] = `A file is locked by another program: ${message}`;
      this.addActivity(
        'error',
        'error',
        `${item.name}: a file stayed locked after ${maxAttempts} retries`,
        { itemId: item.id, relativePath },
      );
      this.notify({
        kind: 'locked_file',
        title: 'A protected file is locked',
        body: 'Close the program using it. ElfSync will keep retrying.',
      });
      this.ingestRetries.delete(key);
      await this.persist();
      // Keep trying slowly at the maximum backoff; attempts stay recorded so a
      // still-locked file keeps showing the error rather than resetting.
      const timer = setTimeout(() => {
        void this.handleWatcherFile(item.id, relativePath).catch(() => undefined);
      }, this.retryMaxMs * 4);
      timer.unref?.();
      this.ingestRetries.set(key, { attempts: maxAttempts + 1, timer, lastError: message });
      return;
    }
    const delay = Math.min(this.retryMaxMs * 2, this.retryBaseMs * 2 ** attempts);
    this.addActivity('retry', 'warn', `${item.name}: a file is locked; retrying (${attempts}/${maxAttempts})`, {
      itemId: item.id,
      relativePath,
    });
    const timer = setTimeout(() => {
      void this.handleWatcherFile(item.id, relativePath).catch(() => undefined);
    }, delay);
    timer.unref?.();
    this.ingestRetries.set(key, { attempts, timer, lastError: message });
    await this.persist();
  }

  private async ingestRelativePath(
    item: ItemRecord,
    relativePath: string,
    options: { fromWatcher?: boolean } = {},
  ): Promise<void> {
    const localPath = item.localPaths[this.state.localDeviceId];
    if (!localPath) return;
    const rootDir = item.type === 'folder' ? localPath : path.dirname(localPath);
    const absolute = path.join(rootDir, ...relativePath.split('/'));
    // Misconfigured ignore rules mean a file in a protected folder can be
    // ignored by the watcher and the scanner alike.
    if (item.type === 'folder' && createIgnoreMatcher(item.ignoreRules)(relativePath)) return;
    let stats;
    try {
      stats = await lstat(absolute);
    } catch (error) {
      if (isLockedError(error)) {
        await this.scheduleLockedRetry(item, relativePath, error);
        return;
      }
      stats = null;
    }
    if (stats && stats.isFile() && !stats.isSymbolicLink()) {
      if (stats.size > this.state.settings.maxFileSizeBytes) {
        const list = new Set(this.state.oversizedFiles[item.id] ?? []);
        list.add(relativePath);
        this.state.oversizedFiles[item.id] = [...list].sort();
        this.state.itemErrors[item.id] = `1 file exceeds the ${formatBytes(
          this.state.settings.maxFileSizeBytes,
        )} limit`;
        this.addActivity('error', 'warn', `${item.name}/${relativePath} is larger than the size limit and was flagged`, {
          itemId: item.id,
          relativePath,
        });
        await this.persist();
        return;
      }
      const file = this.state.files.find(
        (entry) => entry.itemId === item.id && entry.relativePath === relativePath,
      );
      if (file) {
        const heads = headsForFile(this.state, file.id);
        if (heads.length > 1) return; // conflict open
        let content: Uint8Array;
        try {
          if (this.testHooks.beforeReadFile) await this.testHooks.beforeReadFile(absolute);
          content = new Uint8Array(await readFile(absolute));
        } catch (error) {
          if (isLockedError(error)) {
            await this.scheduleLockedRetry(item, relativePath, error);
            return;
          }
          throw error;
        }
        const head = heads[0];
        if (head && !head.deleted && head.contentHash === hashContent(content)) return;
        // Mass damage check for watcher-driven single changes.
        if (!(this.state.suppressMassDamageUntil && this.state.suppressMassDamageUntil > this.now().toISOString())) {
          const damaged = this.recordDamageEvents(item.id, [file.id], this.now().getTime());
          const activeCount = this.countKnownFiles(item.id);
          if (
            damaged > this.state.settings.massDamageMinFiles &&
            damaged / Math.max(1, activeCount) > this.state.settings.massDamageRatio
          ) {
            this.state.itemPauseReasons[item.id] = 'mass_change';
            await this.closeWatcher(item.id);
            await this.cancelJobsForItem(item.id, 'mass_change');
            this.addActivity('pause', 'error', `${item.name} was paused after a large number of files changed at once`, { itemId: item.id });
            this.notify({
              kind: 'mass_change',
              title: `${item.name} was paused to protect your backup`,
              body: 'A large number of files changed or vanished at once. Check the folder, then resume.',
            });
            await this.persist();
            return;
          }
        }
        await this.ingestFile(item, relativePath, absolute, {
          size: stats.size,
          modifiedTime: stats.mtime.toISOString(),
          preloadedContent: content,
        });
        return;
      }
      // New file.
      await this.ingestFile(item, relativePath, absolute, {
        size: stats.size,
        modifiedTime: stats.mtime.toISOString(),
      });
      return;
    }
    if (!stats || (!stats.isFile() && !stats.isDirectory())) {
      // The file vanished after the quiet period: record a deletion, but never
      // treat a missing root as a mass deletion (handled by callers).
      const file = this.state.files.find(
        (entry) => entry.itemId === item.id && entry.relativePath === relativePath,
      );
      if (!file) return;
      const heads = headsForFile(this.state, file.id);
      if (heads.length === 0 || heads.every((head) => head.deleted)) return;
      if (heads.length > 1) return;
      await this.enqueueDeletion(item, file);
      await this.persist();
    }
    void options;
  }

  private countKnownFiles(itemId: string): number {
    const active = new Set<string>();
    for (const file of this.state.files.filter((entry) => entry.itemId === itemId)) {
      const heads = headsForFile(this.state, file.id);
      if (heads.length === 0 || heads.some((head) => !head.deleted)) active.add(file.id);
    }
    return Math.max(1, active.size);
  }

  private pendingVersionJobs(itemId: string, fileId: string | undefined, relativePath: string): UploadJob[] {
    return this.state.uploadQueue.filter((job) => {
      if (job.kind !== 'upsert-version' || job.itemId !== itemId || !job.version) return false;
      if (fileId && job.version.fileId === fileId) return true;
      const knownFile = this.state.files.find((entry) => entry.id === job.version!.fileId);
      if (knownFile && knownFile.relativePath === relativePath) return true;
      return job.newFile?.relativePath === relativePath;
    });
  }

  private async cancelPendingJobs(jobs: UploadJob[]): Promise<void> {
    if (jobs.length === 0) return;
    const ids = new Set(jobs.map((job) => job.id));
    for (const job of jobs) await this.store.deleteBlob(job.blobFile);
    this.state.uploadQueue = this.state.uploadQueue.filter((job) => !ids.has(job.id));
  }

  private readonly keyLocks = new Map<string, Promise<void>>();

  /**
   * Serialize ingest/delete decisions for one file. Watcher events and
   * reconciliation can otherwise both pass the "no pending job" check while an
   * encrypted blob is still being written, creating two versions for one save.
   */
  private async withKeyLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.keyLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => gate);
    this.keyLocks.set(key, chained);
    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.keyLocks.get(key) === chained) this.keyLocks.delete(key);
    }
  }

  private async ingestFile(
    item: ItemRecord,
    relativePath: string,
    absolute: string,
    info: {
      size: number;
      modifiedTime: string;
      preloadedContent?: Uint8Array;
    },
  ): Promise<UploadJob | null> {
    if (!this.vaultKey) return null;
    return this.withKeyLock(`${item.id}\0${relativePath}`, () =>
      this.ingestFileLocked(item, relativePath, absolute, info),
    );
  }

  private async ingestFileLocked(
    item: ItemRecord,
    relativePath: string,
    absolute: string,
    info: {
      size: number;
      modifiedTime: string;
      preloadedContent?: Uint8Array;
    },
  ): Promise<UploadJob | null> {
    if (!this.vaultKey) return null;
    this.requireUnlocked();
    let content: Uint8Array;
    try {
      if (this.testHooks.beforeReadFile) await this.testHooks.beforeReadFile(absolute);
      content = info.preloadedContent ?? new Uint8Array(await readFile(absolute));
    } catch (error) {
      if (isLockedError(error)) {
        await this.scheduleLockedRetry(item, relativePath, error);
        return null;
      }
      throw error;
    }
    const contentHash = hashContent(content);
    let file = this.state.files.find(
      (entry) => entry.itemId === item.id && entry.relativePath === relativePath,
    );
    const heads = file ? headsForFile(this.state, file.id) : [];
    if (heads.length > 1) return null;
    const singleHead = heads.length === 1 ? heads[0]! : null;

    // Coalesce repeated reconciles/events against jobs that are already queued
    // (for example while offline) so one change never becomes two versions.
    const pending = this.pendingVersionJobs(item.id, file?.id, relativePath);
    const pendingDeletes = pending.filter((job) => job.version?.deleted);
    const pendingUpserts = pending.filter((job) => !job.version?.deleted);
    if (pendingDeletes.length > 0) {
      await this.cancelPendingJobs(pendingDeletes);
      const hasLiveHead = singleHead && !singleHead.deleted;
      if (hasLiveHead && singleHead.contentHash === contentHash && pendingUpserts.length === 0) {
        return null; // file reappeared unchanged before deletion was committed
      }
    }
    if (pendingUpserts.length > 0) {
      if (pendingUpserts.some((job) => job.version!.contentHash === contentHash)) {
        return null;
      }
      // Keep only the newest queued content for this file.
      await this.cancelPendingJobs(pendingUpserts);
      // Re-evaluate the file record after cancelling (the committed head stays).
    }
    if (singleHead && !singleHead.deleted && singleHead.contentHash === contentHash) return null;

    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    let newFile: FileRecord | undefined;
    if (!file) {
      file = {
        id: randomId('file'),
        itemId: item.id,
        relativePath,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      newFile = file;
    }
    // The base for a sync edit is the version last materialised on this
    // computer; for backup and first files it is the single current head.
    const baseId =
      (item.mode === 'sync' ? this.state.localHeadByFile[file.id] : undefined) ??
      singleHead?.id ??
      null;
    const baseVersion = baseId
      ? this.state.versions.find((version) => version.id === baseId && !this.state.removedVersionIds[version.id])
      : null;

    let windowStart = nowIso;
    let versionGroupId = `${file.id}:${nowDate.getTime()}`;
    if (
      baseVersion &&
      !baseVersion.deleted &&
      nowDate.getTime() - new Date(baseVersion.windowStart).getTime() < this.versionGroupMs &&
      nowDate.getTime() >= new Date(baseVersion.windowStart).getTime()
    ) {
      windowStart = baseVersion.windowStart;
      versionGroupId = baseVersion.versionGroupId;
    }

    const version: VersionRecord = {
      id: randomId('ver'),
      fileId: file.id,
      itemId: item.id,
      deviceId: this.state.localDeviceId,
      parentVersionIds: baseVersion ? [baseVersion.id] : [],
      baseVersionId: baseVersion ? baseVersion.id : null,
      contentHash,
      size: content.length,
      modifiedTime: info.modifiedTime,
      createdAt: nowIso,
      deleted: false,
      objectId: randomId('obj'),
      storageId: null,
      objectPath: currentObjectPath(item, relativePath),
      versionGroupId,
      windowStart,
      kind: 'normal',
    };
    return this.enqueueVersionJob({
      item,
      file,
      newFile,
      version,
      content,
    });
  }

  private async enqueueDeletion(item: ItemRecord, file: FileRecord): Promise<UploadJob | null> {
    return this.withKeyLock(`${item.id}\0${file.relativePath}`, () =>
      this.enqueueDeletionLocked(item, file),
    );
  }

  private async enqueueDeletionLocked(item: ItemRecord, file: FileRecord): Promise<UploadJob | null> {
    const pending = this.pendingVersionJobs(item.id, file.id, file.relativePath);
    if (pending.some((job) => job.version?.deleted)) return null;
    if (pending.length > 0) await this.cancelPendingJobs(pending);
    const heads = headsForFile(this.state, file.id);
    if (heads.length !== 1 || heads[0]!.deleted) return null;
    const base = heads[0]!;
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const windowStart = nowIso;
    const version: VersionRecord = {
      id: randomId('ver'),
      fileId: file.id,
      itemId: item.id,
      deviceId: this.state.localDeviceId,
      parentVersionIds: [base.id],
      baseVersionId: base.id,
      contentHash: '',
      size: 0,
      modifiedTime: nowIso,
      createdAt: nowIso,
      deleted: true,
      objectId: null,
      storageId: null,
      objectPath: null,
      versionGroupId: `${file.id}:${nowDate.getTime()}:del`,
      windowStart,
      kind: 'tombstone',
    };
    return this.enqueueVersionJob({ item, file, version });
  }

  private async enqueueVersionJob(input: {
    item: ItemRecord;
    file: FileRecord;
    newFile?: FileRecord;
    version: VersionRecord;
    content?: Uint8Array;
  }): Promise<UploadJob | null> {
    this.requireUnlocked();
    const jobId = randomId('job');
    const recordNo = this.state.nextRecordNo;
    this.state.nextRecordNo += 1;
    const job: UploadJob = {
      id: jobId,
      kind: 'upsert-version',
      itemId: input.item.id,
      recordNo,
      jobCreatedAt: input.version.createdAt,
      attempts: 0,
      nextRetryAt: null,
      stage: 'queued',
      version: { ...input.version },
      newFile: input.newFile,
      ...(input.content
        ? { blobFile: `${jobId}.obj.enc.json` }
        : {}),
    };
    if (input.version.deleted) {
      job.ops = this.buildVersionOps(input.item, input.file, input.version, undefined, job);
      job.stage = 'content-uploaded';
    } else {
      if (!input.content || !this.vaultKey) return null;
      try {
        if (this.testHooks.beforeQueueWrite) await this.testHooks.beforeQueueWrite();
        const encrypted = encryptFileObject(this.vaultKey, {
          objectId: input.version.objectId!,
          path: input.version.objectPath!,
          content: input.content,
          modifiedTime: input.version.modifiedTime,
        });
        await this.store.writeBlob(job.blobFile!, encrypted);
      } catch (error) {
        if (error instanceof DiskFullError || isDiskFullError(error)) {
          this.handleDiskFull();
          return null;
        }
        throw error;
      }
    }
    this.state.uploadQueue.push(job);
    await this.persist();
    await this.testHooks.onStage?.('after-enqueue', job);
    return job;
  }

  private enqueueRecordJob(itemId: string, ops: RemoteOp[]): UploadJob {
    const nowIso = this.now().toISOString();
    const job: UploadJob = {
      id: randomId('job'),
      kind: 'record',
      itemId,
      recordNo: this.state.nextRecordNo,
      jobCreatedAt: nowIso,
      attempts: 0,
      nextRetryAt: null,
      stage: 'queued',
      ops: ops.map((op) => JSON.parse(JSON.stringify(op)) as RemoteOp),
    };
    this.state.nextRecordNo += 1;
    this.state.uploadQueue.push(job);
    return job;
  }

  private finishedVersionMap(job: UploadJob): VersionRecord[] {
    const version = job.version!;
    const existing = versionsForFile(this.state, version.fileId).filter(
      (entry) => entry.id !== version.id && !this.state.removedVersionIds[entry.id],
    );
    return [...existing, version];
  }

  private buildVersionOps(
    item: ItemRecord,
    file: FileRecord,
    version: VersionRecord,
    storageId: string | undefined,
    job: UploadJob,
  ): RemoteOp[] {
    const finalVersion: VersionRecord = {
      ...version,
      storageId: storageId ?? version.storageId ?? null,
    };
    const nowIso = this.now().toISOString();
    const ops: RemoteOp[] = [];
    if (job.newFile) ops.push({ type: 'upsertFile', file: job.newFile });
    ops.push({ type: 'upsertVersion', version: finalVersion });
    const all = this.finishedVersionMap({ ...job, version: finalVersion });
    const prune = selectVersionsToPrune(this.state, file, all, {
      versionsToKeep: this.state.settings.versionsToKeep,
    }).filter((entry) => entry.id !== finalVersion.id);
    job.prunedVersionIds = prune.map((entry) => entry.id);
    for (const old of prune) {
      ops.push({ type: 'removeVersion', versionId: old.id, at: nowIso });
    }
    job.version = finalVersion;
    void item;
    return ops;
  }

  private handleDiskFull(): void {
    if (!this.state.issues.diskFull) {
      this.addActivity('error', 'error', 'Local disk is full: backups are paused');
      this.notify({
        kind: 'disk_full',
        title: 'Your local disk is full',
        body: 'ElfSync paused backups so it cannot lose changes. Free some space, then resume.',
      });
    }
    this.state.issues.diskFull = true;
    this.state.pausedGlobal = true;
    void this.persist().catch(() => undefined);
  }

  // ---------------------------------------------------------------------
  // Upload queue
  // ---------------------------------------------------------------------

  async processQueue(): Promise<void> {
    if (this.processing) {
      this.processAgain = true;
      if (this.processLoopPromise) return this.processLoopPromise;
      return;
    }
    this.processing = true;
    this.processLoopPromise = (async () => {
      try {
        let stop = false;
        do {
          this.processAgain = false;
          if (this.shuttingDown || !this.isUnlocked()) break;
          if (this.state.pausedGlobal) break;
          if (this.state.issues.rootIssue) break;
          if (this.state.issues.destinationFull) break;
          const nowMs = this.now().getTime();
          const snapshot = [...this.state.uploadQueue];
          let didOne = false;
          for (const job of snapshot) {
            if (!this.state.uploadQueue.includes(job)) continue;
            if (this.state.itemPauseReasons[job.itemId] && job.kind === 'upsert-version') {
              continue;
            }
            if (job.nextRetryAt && new Date(job.nextRetryAt).getTime() > nowMs) continue;
            didOne = true;
            try {
              await this.processJob(job);
            } catch (error) {
              if (error instanceof DiskFullError || isDiskFullError(error)) {
                this.handleDiskFull();
                stop = true;
                break;
              }
              if (error instanceof StorageError) {
                stop = await this.handleJobFailure(job, error);
              } else {
                throw error;
              }
            }
            if (!this.shuttingDown) this.processAgain = true;
            break;
          }
          if (!didOne || stop) break;
        } while (this.processAgain && !this.shuttingDown);
      } finally {
        this.processing = false;
        this.processLoopPromise = null;
      }
    })();
    await this.processLoopPromise;
  }

  private async processJob(job: UploadJob): Promise<void> {
    this.requireUnlocked();
    if (job.kind === 'upsert-version') {
      if (job.stage === 'queued') {
        if (job.version!.deleted) {
          job.stage = 'content-uploaded';
          await this.persist();
        } else {
          if (!job.blobFile) throw new Error('Queued upload has no encrypted blob');
          const blob = await this.store.readBlob(job.blobFile);
          const uploadPath =
            job.version!.objectPath ??
            currentObjectPath(this.getItemOrThrow(job.itemId), this.getFileOrThrow(job.version!.fileId).relativePath);
          const put = await this.storage.put(uploadPath, blob);
          const version: VersionRecord = {
            ...job.version!,
            storageId: put.id,
            objectPath: uploadPath,
          };
          job.version = version;
          this.state.storageLocations[version.id] = { storageId: put.id, path: put.path };
          const item = this.getItemOrThrow(job.itemId);
          const file =
            this.state.files.find((entry) => entry.id === version.fileId) ??
            job.newFile ??
            this.getFileOrThrow(version.fileId);
          job.ops = this.buildVersionOps(item, file, version, put.id, job);
          job.stage = 'content-uploaded';
          job.lastError = undefined;
          job.lastErrorKind = undefined;
          await this.persist();
          await this.testHooks.onStage?.('after-content-upload', job);
        }
      }
      if (job.stage === 'content-uploaded') {
        await this.uploadRecordForJob(job);
        await this.testHooks.onStage?.('after-record-upload', job);
      }
      if (job.stage === 'record-uploaded') {
        await this.commitJob(job);
        await this.testHooks.onStage?.('after-move', job);
      }
      return;
    }

    if (job.kind === 'record') {
      if (job.stage === 'queued') {
        await this.uploadRecordForJob(job);
        await this.testHooks.onStage?.('after-record-upload', job);
      }
      if (job.stage === 'record-uploaded') {
        await this.commitJob(job);
        await this.testHooks.onStage?.('after-move', job);
      }
    }
  }

  private async uploadRecordForJob(job: UploadJob): Promise<void> {
    this.requireUnlocked();
    const recordObjectId = `rec_${this.state.localDeviceId}_${job.recordNo}`;
    const recordPath = `records/${this.state.localDeviceId}/${String(job.recordNo).padStart(6, '0')}.json.enc`;
    job.recordObjectId = recordObjectId;
    job.recordPath = recordPath;

    const device = this.localDevice();
    const nowIso = this.now().toISOString();
    const deviceOp: RemoteOp = {
      type: 'upsertDevice',
      device: {
        ...device,
        lastSeen: nowIso,
        latestRecordNo: job.recordNo,
      },
    };
    const ops = [...(job.ops ?? []), deviceOp];
    job.ops = ops;

    // If a previous attempt uploaded the record but crashed before saving the
    // stage, adopt the existing record instead of writing a second one.
    let existing: StorageObject | undefined;
    try {
      const listed = await this.storage.list(`records/${this.state.localDeviceId}/`);
      existing = listed.find((object) => object.path === recordPath);
    } catch (error) {
      if (error instanceof StorageError && error.kind === 'not_found') throw error;
      throw error;
    }

    let storageId = existing?.id;
    if (!existing) {
      const encrypted = encryptRecordObject(this.vaultKey!, {
        objectId: recordObjectId,
        path: recordPath,
        deviceId: this.state.localDeviceId,
        recordNo: job.recordNo,
        createdAt: job.jobCreatedAt,
        ops,
      });
      const put = await this.storage.put(recordPath, encrypted);
      storageId = put.id;
    }
    job.recordStorageId = storageId!;
    job.stage = 'record-uploaded';
    job.lastError = undefined;
    job.lastErrorKind = undefined;
    await this.persist();
  }

  private async commitJob(job: UploadJob): Promise<void> {
    this.requireUnlocked();
    const ops = job.ops ?? [];
    const prunedVersions = (job.prunedVersionIds ?? [])
      .map((id) => this.state.versions.find((version) => version.id === id))
      .filter((version): version is VersionRecord => Boolean(version));
    const prunedStorage = prunedVersions
      .map((version) => this.state.storageLocations[version.id] ?? (version.storageId ? { storageId: version.storageId, path: version.objectPath ?? '' } : null))
      .filter((entry): entry is { storageId: string; path: string } => Boolean(entry));

    applyRemoteOps(this.state, ops);
    if (job.version?.id) {
      if (job.version.storageId) {
        const loc = this.state.storageLocations[job.version.id] ?? {
          storageId: job.version.storageId,
          path: job.version.objectPath ?? '',
        };
        this.state.storageLocations[job.version.id] = loc;
      }
      const file = this.state.files.find((entry) => entry.id === job.version!.fileId);
      if (file) this.state.localHeadByFile[file.id] = job.version.id;
    }
    if (job.recordPath && job.recordStorageId) {
      this.state.knownRecords[job.recordPath] = {
        deviceId: this.state.localDeviceId,
        recordNo: job.recordNo,
        createdAt: job.jobCreatedAt,
        storageId: job.recordStorageId,
        path: job.recordPath,
      };
    }
    const device = this.localDevice();
    device.lastSeen = this.now().toISOString();
    device.latestRecordNo = Math.max(device.latestRecordNo, job.recordNo);
    this.state.devices[device.id] = device;
    this.state.nextRecordNo = Math.max(this.state.nextRecordNo, job.recordNo + 1);

    if (job.kind === 'upsert-version' && job.version) {
      const file = this.state.files.find((entry) => entry.id === job.version!.fileId);
      if (file) {
        await this.rearrangeFileObjects(file.itemId, file.id);
        if (job.version.deleted) {
          this.addActivity('delete', 'info', `Deleted ${file.relativePath}`, {
            itemId: file.itemId,
            relativePath: file.relativePath,
          });
        } else if (job.version.kind === 'merge') {
          this.addActivity('merge', 'success', `Merged changes to ${file.relativePath}`, {
            itemId: file.itemId,
            relativePath: file.relativePath,
          });
        } else if (job.version.kind === 'resolution') {
          this.addActivity('merge', 'success', `Resolved a conflict in ${file.relativePath}`, {
            itemId: file.itemId,
            relativePath: file.relativePath,
          });
        } else if (job.version.kind === 'conflict-copy') {
          this.addActivity('merge', 'info', `Kept conflict copy ${file.relativePath}`, {
            itemId: file.itemId,
            relativePath: file.relativePath,
          });
        } else {
          this.addActivity('upload', 'success', `Backed up ${file.relativePath}`, {
            itemId: file.itemId,
            relativePath: file.relativePath,
          });
        }
      }
      this.state.lastBackupAt = this.now().toISOString();
      this.state.issues.authLost = false;
      this.state.issues.destinationFull = false;
    }

    // Remove the completed job and its encrypted queue blob, then save.
    this.state.uploadQueue = this.state.uploadQueue.filter((entry) => entry.id !== job.id);
    await this.store.deleteBlob(job.blobFile);
    await this.persist();

    // Remove old encrypted objects whose versions were pruned by this record.
    for (const location of prunedStorage) {
      await this.storage.delete(location.storageId).catch(() => undefined);
    }

    await this.maybeWriteSnapshot().catch(() => undefined);
  }

  private async handleJobFailure(job: UploadJob, error: StorageError): Promise<boolean> {
    const nowMs = this.now().getTime();
    const nowIso = new Date(nowMs).toISOString();
    const item = this.state.items.find((entry) => entry.id === job.itemId);
    switch (error.kind) {
      case 'offline':
      case 'rate_limited': {
        this.scheduleRetry(job, error, nowMs);
        this.addActivity('retry', 'warn', `Waiting for connection; will retry (${error.kind})`, {
          itemId: job.itemId,
          relativePath: this.jobRelativePath(job),
        });
        await this.persist();
        return true;
      }
      case 'unauthorized': {
        this.scheduleRetry(job, error, nowMs);
        if (!this.state.issues.authLost) {
          this.addActivity('auth', 'error', 'Google access was revoked or expired. Sign in again; the queue is kept.', {
            itemId: job.itemId,
          });
          this.notify({
            kind: 'auth_lost',
            title: 'ElfSync lost Google access',
            body: 'Sign in again to keep backing up. Queued changes are kept and nothing is deleted.',
          });
        }
        this.state.issues.authLost = true;
        await this.persist();
        return true;
      }
      case 'full': {
        if (!this.state.issues.destinationFull) {
          this.addActivity('error', 'error', 'Backup destination is full. Uploads stopped; queue kept and history not deleted.', {
            itemId: job.itemId,
          });
          this.notify({
            kind: 'destination_full',
            title: 'Your backup destination is full',
            body: 'Uploads stopped and the queue is kept. ElfSync never deletes history early to make room.',
          });
        }
        this.state.issues.destinationFull = true;
        job.attempts += 1;
        job.lastErrorKind = error.kind;
        job.lastError = error.message;
        job.nextRetryAt = null;
        await this.persist();
        return true;
      }
      case 'not_found': {
        try {
          const status = await this.storage.rootStatus();
          this.rootStatus = status;
          if (status !== 'ok') {
            this.handleRootIssue(status);
            await this.persist();
            return true;
          }
        } catch {
          // fall through to ordinary retry
        }
        this.scheduleRetry(job, error, nowMs);
        this.addActivity('retry', 'warn', `Backup destination item not found; will retry (${error.kind})`, {
          itemId: job.itemId,
        });
        await this.persist();
        return true;
      }
      case 'invalid':
      case 'unsupported': {
        this.state.itemErrors[job.itemId] = error.message;
        job.lastErrorKind = error.kind;
        job.lastError = error.message;
        job.attempts += 1;
        job.nextRetryAt = new Date(nowMs + this.retryMaxMs * 10).toISOString();
        this.addActivity('error', 'error', `Upload failed: ${error.message}`, {
          itemId: job.itemId,
          relativePath: this.jobRelativePath(job),
        });
        await this.persist();
        return true;
      }
      default: {
        this.scheduleRetry(job, error, nowMs);
        this.addActivity('retry', 'warn', `Upload failed (${error.message}); will retry`, {
          itemId: job.itemId,
        });
        await this.persist();
        return true;
      }
    }
    void item;
    void nowIso;
  }

  private jobRelativePath(job: UploadJob): string | undefined {
    if (!job.version) return undefined;
    return this.state.files.find((file) => file.id === job.version!.fileId)?.relativePath;
  }

  private scheduleRetry(job: UploadJob, error: StorageError, nowMs: number): void {
    job.attempts += 1;
    job.lastErrorKind = error.kind;
    job.lastError = error.message;
    const exponent = Math.min(job.attempts - 1, 8);
    const base = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** exponent);
    const jitter = 0.75 + Math.random() * 0.5;
    const delay = Math.max(base * jitter, error.retryAfterMs ?? 0);
    job.nextRetryAt = new Date(nowMs + delay).toISOString();
  }

  private async rearrangeFileObjects(itemId: string, fileId: string): Promise<void> {
    const item = this.state.items.find((entry) => entry.id === itemId);
    const file = this.state.files.find((entry) => entry.id === fileId);
    if (!item || !file) return;
    const versions = versionsForFile(this.state, fileId).filter(
      (version) => !version.deleted && version.storageId && version.objectPath !== null,
    );
    if (versions.length === 0) return;
    const heads = headsForFile(this.state, fileId);
    const activeHeads = new Set(heads.filter((head) => !head.deleted).map((head) => head.id));
    const deletedState = heads.length > 0 && heads.every((head) => head.deleted);
    let deletedCurrentId: string | null = null;
    if (deletedState) {
      const nonDeleted = [...versions].sort(
        (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      );
      deletedCurrentId = nonDeleted[0]?.id ?? null;
    }

    for (const version of versions) {
      let desired: string;
      if (activeHeads.has(version.id)) {
        desired = currentObjectPath(item, file.relativePath);
      } else if (deletedState && version.id === deletedCurrentId) {
        desired = deletedObjectPath(item, file.relativePath);
      } else {
        const stamp = formatVersionStamp(version.createdAt);
        const sameStamp = versions
          .filter((entry) => formatVersionStamp(entry.createdAt) === stamp)
          .sort((a, b) => a.id.localeCompare(b.id));
        const collisionIndex = Math.max(0, sameStamp.findIndex((entry) => entry.id === version.id));
        desired = historyObjectPath(item, file.relativePath, version, collisionIndex);
      }
      const current = this.state.storageLocations[version.id] ?? {
        storageId: version.storageId!,
        path: version.objectPath!,
      };
      if (current.path === desired) continue;
      const moved = await moveStorageObject(this.storage, current.storageId, desired);
      this.state.storageLocations[version.id] = { storageId: moved.id, path: moved.path };
      if (moved.id !== version.storageId) {
        const stored = this.state.versions.find((entry) => entry.id === version.id);
        if (stored) stored.storageId = moved.id;
      }
    }
  }

  private async writeSnapshotWithKey(
    key: Uint8Array,
    doc: VaultDocument,
    recordNo: number,
  ): Promise<void> {
    void doc;
    const deviceId = this.state.localDeviceId;
    const createdAt = this.now().toISOString();
    const objectId = `snap_${deviceId}_${recordNo}`;
    const snapshotPath = `snapshots/${deviceId}/${String(recordNo).padStart(6, '0')}.json.enc`;
    const encrypted = encryptSnapshotObject(key, {
      objectId,
      path: snapshotPath,
      deviceId,
      recordNo,
      createdAt,
      items: this.state.items,
      files: this.state.files,
      versions: this.state.versions,
      devices: this.state.devices,
      removedItemIds: this.state.removedItemIds,
      removedFileIds: this.state.removedFileIds,
      removedVersionIds: this.state.removedVersionIds,
    });
    await this.storage.put(snapshotPath, encrypted);
  }

  private async maybeWriteSnapshot(): Promise<void> {
    if (!this.vaultKey || !this.vaultDoc) return;
    const device = this.localDevice();
    if (
      this.state.lastSnapshotRecordNo === 0 ||
      device.latestRecordNo - this.state.lastSnapshotRecordNo >= this.snapshotEvery
    ) {
      const recordNo = device.latestRecordNo;
      if (recordNo <= 0) return;
      await this.writeSnapshotWithKey(this.vaultKey, this.vaultDoc, recordNo);
      this.state.lastSnapshotRecordNo = recordNo;
      await this.persist();
    }
  }

  // ---------------------------------------------------------------------
  // Remote index rebuild, polling and conflict handling
  // ---------------------------------------------------------------------

  private async rebuildRemoteStateFromDrive(): Promise<void> {
    this.requireUnlocked();
    const all = await this.storage.list();
    const snapshotObjects = all.filter(
      (object) => object.path.startsWith('snapshots/') && object.path.endsWith('.json.enc'),
    );
    const recordObjects = all
      .filter((object) => object.path.startsWith('records/') && object.path.endsWith('.json.enc'))
      .sort((a, b) => a.path.localeCompare(b.path));

    const removeKnown = new Set<string>();
    let loadedSnapshot = false;
    for (const snapshotObject of snapshotObjects) {
      try {
        const bytes = await this.storage.get(snapshotObject.id);
        const payload = decryptSnapshotObject(this.vaultKey!, bytes, {
          path: snapshotObject.path,
        });
        this.state.items = payload.items;
        this.state.files = payload.files;
        this.state.versions = payload.versions;
        this.state.devices = payload.devices;
        this.state.removedItemIds = payload.removedItemIds ?? {};
        this.state.removedFileIds = payload.removedFileIds ?? {};
        this.state.removedVersionIds = payload.removedVersionIds ?? {};
        this.state.lastSnapshotRecordNo = payload.recordNo;
        loadedSnapshot = true;
        break;
      } catch (error) {
        if (error instanceof ObjectIntegrityError && error.code === 'path_mismatch') {
          const bytes = await this.storage.get(snapshotObject.id);
          try {
            const payload = decryptSnapshotObject(this.vaultKey!, bytes);
            this.state.items = payload.items;
            this.state.files = payload.files;
            this.state.versions = payload.versions;
            this.state.devices = payload.devices;
            this.state.removedItemIds = payload.removedItemIds ?? {};
            this.state.removedFileIds = payload.removedFileIds ?? {};
            this.state.removedVersionIds = payload.removedVersionIds ?? {};
            this.state.lastSnapshotRecordNo = payload.recordNo;
            loadedSnapshot = true;
            break;
          } catch {
            // try older snapshot
          }
        }
      }
    }
    if (!loadedSnapshot) {
      this.state.items = [];
      this.state.files = [];
      this.state.versions = [];
      this.state.removedItemIds = {};
      this.state.removedFileIds = {};
      this.state.removedVersionIds = {};
      this.state.lastSnapshotRecordNo = 0;
    }
    // Local known records can be rebuilt from the full listing.
    const known: ProfileState['knownRecords'] = {};
    const decryptedRecords: Array<{
      createdAt: string;
      deviceId: string;
      recordNo: number;
      ops: RemoteOp[];
      path: string;
      storageId: string;
    }> = [];
    for (const recordObject of recordObjects) {
      try {
        const bytes = await this.storage.get(recordObject.id);
        const { payload } = decryptRecordObject(this.vaultKey!, bytes, {
          path: recordObject.path,
        });
        decryptedRecords.push({
          createdAt: payload.createdAt,
          deviceId: payload.deviceId,
          recordNo: payload.recordNo,
          ops: payload.ops,
          path: recordObject.path,
          storageId: recordObject.id,
        });
        known[recordObject.path] = {
          deviceId: payload.deviceId,
          recordNo: payload.recordNo,
          createdAt: payload.createdAt,
          storageId: recordObject.id,
          path: recordObject.path,
        };
      } catch {
        // An unreadable or damaged record is ignored during rebuild; a newer
        // snapshot still covers the state. Restoring a file checks its object.
        removeKnown.add(recordObject.path);
        this.addActivity('error', 'warn', 'Skipped an unreadable change record during rebuild');
      }
    }
    decryptedRecords.sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) ||
        a.deviceId.localeCompare(b.deviceId) ||
        a.recordNo - b.recordNo,
    );
    for (const record of decryptedRecords) {
      applyRemoteOps(this.state, record.ops);
    }
    this.state.knownRecords = known;
    for (const device of Object.values(this.state.devices)) {
      if (device.id === this.state.localDeviceId) continue;
    }
    // Populate current object paths for versions that have a storage ID.
    const pathByStorageId = new Map(all.map((object) => [object.id, object.path]));
    for (const version of this.state.versions) {
      if (version.storageId) {
        const actualPath = pathByStorageId.get(version.storageId);
        if (actualPath) {
          this.state.storageLocations[version.id] = {
            storageId: version.storageId,
            path: actualPath,
          };
        }
      }
    }
    await this.persist();
  }

  async pollRemote(options: { skipRootCheck?: boolean } = {}): Promise<void> {
    if (!this.isUnlocked() || this.restoreInProgress) return;
    if (this.pollBusy) return;
    this.pollBusy = true;
    try {
      if (!options.skipRootCheck) {
        const status = await this.storage.rootStatus();
        this.rootStatus = status;
        if (status !== 'ok') {
          this.handleRootIssue(status);
          await this.persist();
          return;
        }
        this.state.issues.rootIssue = null;
      }
      const all = await this.storage.list();
      const recordObjects = all
        .filter((object) => object.path.startsWith('records/') && object.path.endsWith('.json.enc'))
        .sort((a, b) => a.path.localeCompare(b.path));
      const newObjects = recordObjects.filter((object) => !this.state.knownRecords[object.path]);
      const newRecords: Array<{
        createdAt: string;
        deviceId: string;
        recordNo: number;
        ops: RemoteOp[];
        path: string;
        storageId: string;
        modifiedTime: string;
      }> = [];
      for (const object of newObjects) {
        try {
          const bytes = await this.storage.get(object.id);
          const { payload } = decryptRecordObject(this.vaultKey!, bytes, {
            path: object.path,
          });
          newRecords.push({
            createdAt: payload.createdAt,
            deviceId: payload.deviceId,
            recordNo: payload.recordNo,
            ops: payload.ops,
            path: object.path,
            storageId: object.id,
            modifiedTime: object.modifiedTime,
          });
        } catch {
          this.addActivity('error', 'warn', 'Skipped an unreadable record while checking for changes');
        }
      }
      newRecords.sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) ||
          a.deviceId.localeCompare(b.deviceId) ||
          a.recordNo - b.recordNo,
      );
      let remoteChanged = false;
      for (const record of newRecords) {
        applyRemoteOps(this.state, record.ops);
        this.state.knownRecords[record.path] = {
          deviceId: record.deviceId,
          recordNo: record.recordNo,
          createdAt: record.createdAt,
          storageId: record.storageId,
          path: record.path,
        };
        remoteChanged = true;
      }
      // Refresh object locations for versions that may have moved in Drive.
      const pathByStorageId = new Map(all.map((object) => [object.id, object.path]));
      for (const version of this.state.versions) {
        if (version.storageId) {
          const actualPath = pathByStorageId.get(version.storageId);
          if (actualPath) {
            this.state.storageLocations[version.id] = {
              storageId: version.storageId,
              path: actualPath,
            };
          }
        }
      }
      this.state.lastPollAt = this.now().toISOString();
      await this.reconcileSyncFiles();
      await this.resolveSyncConflicts();
      await this.persist();
      void remoteChanged;
    } catch (error) {
      if (error instanceof StorageError) {
        if (error.kind === 'unauthorized') {
          if (!this.state.issues.authLost) {
            this.addActivity('auth', 'error', 'Google access was revoked or expired. Sign in again; the queue is kept.');
            this.notify({
              kind: 'auth_lost',
              title: 'ElfSync lost Google access',
              body: 'Sign in again to keep backing up. Queued changes are kept and nothing is deleted.',
            });
          }
          this.state.issues.authLost = true;
          await this.persist();
        } else if (error.kind === 'offline' || error.kind === 'rate_limited') {
          this.addActivity('retry', 'warn', `Could not check for changes (${error.kind})`);
          await this.persist();
        } else if (error.kind === 'not_found') {
          const status = await this.storage.rootStatus().catch(() => 'missing' as const);
          this.rootStatus = status;
          if (status !== 'ok') this.handleRootIssue(status);
          await this.persist();
        } else {
          this.addActivity('error', 'warn', `Could not check for changes (${error.kind})`);
          await this.persist();
        }
      } else {
        throw error;
      }
    } finally {
      this.pollBusy = false;
    }
  }

  private handleRootIssue(status: 'trashed' | 'missing'): void {
    if (this.state.issues.rootIssue === status) return;
    this.state.issues.rootIssue = status;
    this.addActivity(
      'error',
      'error',
      status === 'trashed'
        ? 'The ElfSync folder was moved to the Drive trash. Uploads stopped.'
        : 'The ElfSync folder is missing from Drive. Uploads stopped; you can rebuild it from local files.',
    );
    this.notify({
      kind: 'root_issue',
      title: status === 'trashed' ? 'ElfSync folder is in the trash' : 'ElfSync folder is missing',
      body:
        status === 'trashed'
          ? 'Uploads stopped. Recover the folder from the Drive trash, or rebuild it from local files.'
          : 'Uploads stopped. Rebuild the folder from your local files, or restore it in Drive.',
    });
  }

  async restoreRootFromTrash(): Promise<void> {
    this.requireUnlocked();
    await this.storage.restoreRootFromTrash();
    this.rootStatus = 'ok';
    this.state.issues.rootIssue = null;
    this.addActivity('info', 'success', 'Recovered the ElfSync folder from the Drive trash');
    await this.persist();
    await this.refreshRemoteStateOnUnlock();
    void this.processQueue().catch(() => undefined);
  }

  async rebuildFromLocal(): Promise<void> {
    this.requireUnlocked();
    await this.storage.ensureRoot();
    this.rootStatus = 'ok';
    this.state.issues.rootIssue = null;
    // Pause watchers/scans while the old index and queue are replaced so a
    // concurrent event cannot enqueue a job against the discarded state.
    this.restoreInProgress = true;
    try {
      // Jobs queued against the old/deleted folder cannot be completed there;
      // reconcile below re-reads current local files and rebuilds the baseline.
      for (const job of this.state.uploadQueue) {
        await this.store.deleteBlob(job.blobFile);
      }
      this.state.uploadQueue = [];
      this.state.itemErrors = {};
      this.state.oversizedFiles = {};
      this.state.damageEvents = {};
      // Re-upload the locked vault metadata and README.
      const doc = this.vaultDoc!;
      await this.storage.put('README.txt', utf8(README_BACKUP_TEXT), { replace: true });
      await this.uploadVaultDocument(doc);
      // Start a fresh record sequence and index in the new folder.
      this.state.knownRecords = {};
      this.state.storageLocations = {};
      this.state.versions = [];
      this.state.files = [];
      this.state.localHeadByFile = {};
      this.state.removedItemIds = {};
      this.state.removedFileIds = {};
      this.state.removedVersionIds = {};
      this.state.lastSnapshotRecordNo = 0;
      const nowIso = this.now().toISOString();
      const ops: RemoteOp[] = [];
      for (const item of this.state.items) {
        const next = { ...item, updatedAt: nowIso };
        ops.push({ type: 'upsertItem', item: next });
      }
      if (ops.length > 0) this.enqueueRecordJob('', ops);
      await this.persist();
    } finally {
      this.restoreInProgress = false;
    }
    await this.reconcileAll();
    await this.processQueue().catch(() => undefined);
    this.addActivity('info', 'success', 'Rebuilt the Drive folder from local files');
  }

  private async purgeExpiredDeleted(): Promise<void> {
    if (!this.isUnlocked()) return;
    const nowMs = this.now().getTime();
    const retention = this.deletedRetentionMs;
    for (const file of [...this.state.files]) {
      const heads = headsForFile(this.state, file.id);
      if (heads.length !== 1 || !heads[0]!.deleted) continue;
      const deletedAt = new Date(heads[0]!.createdAt).getTime();
      if (nowMs - deletedAt < retention) continue;
      const nowIso = this.now().toISOString();
      const versions = versionsForFile(this.state, file.id);
      const storageIds = versions
        .map((version) => version.storageId)
        .filter((id): id is string => Boolean(id));
      const ops: RemoteOp[] = [];
      for (const version of versions) ops.push({ type: 'removeVersion', versionId: version.id, at: nowIso });
      ops.push({ type: 'removeFile', fileId: file.id, at: nowIso });
      for (const op of ops) applyRemoteOp(this.state, op);
      this.enqueueRecordJob(file.itemId, ops);
      this.addActivity('delete', 'info', `Removed ${file.relativePath} from the backup after ${Math.round(retention / 86400000)} days`, {
        itemId: file.itemId,
        relativePath: file.relativePath,
      });
      for (const storageId of storageIds) {
        await this.storage.delete(storageId).catch(() => undefined);
      }
    }
    await this.persist();
  }

  // ---------------------------------------------------------------------
  // Sync materialisation and conflicts
  // ---------------------------------------------------------------------

  private isSyncLinkedHere(item: ItemRecord): boolean {
    return item.mode === 'sync' && Boolean(item.localPaths[this.state.localDeviceId]);
  }

  private async reconcileSyncFiles(): Promise<void> {
    if (!this.vaultKey) return;
    for (const item of this.state.items) {
      if (!this.isSyncLinkedHere(item)) continue;
      for (const file of this.state.files.filter((entry) => entry.itemId === item.id)) {
        if (this.state.removedFileIds[file.id]) continue;
        await this.materializeSyncFile(item, file);
      }
    }
  }

  private localPathForFile(item: ItemRecord, file: FileRecord): string | null {
    const localItemPath = item.localPaths[this.state.localDeviceId];
    if (!localItemPath) return null;
    const root = item.type === 'folder' ? localItemPath : path.dirname(localItemPath);
    return path.join(root, ...file.relativePath.split('/'));
  }

  private async materializeSyncFile(item: ItemRecord, file: FileRecord): Promise<void> {
    if (!this.vaultKey || !this.isSyncLinkedHere(item)) return;
    const localPath = this.localPathForFile(item, file);
    if (!localPath) return;
    const versions = versionsForFile(this.state, file.id);
    const heads = getHeads(versions);
    if (heads.length === 0) return;
    if (heads.length > 1) {
      const activeHeads = heads.filter((head) => !head.deleted);
      const deletedHeads = heads.filter((head) => head.deleted);
      if (activeHeads.length > 0 && deletedHeads.length > 0) {
        // Edit/delete conflict: the edited version is kept and the user is asked.
        const kept = activeHeads[0]!;
        const localHead = this.state.localHeadByFile[file.id];
        const current = heads.find((head) => head.id === localHead);
        if (!current || current.deleted) {
          await this.writeSyncFileContent(item, file, kept, localPath);
          this.state.localHeadByFile[file.id] = kept.id;
        }
      }
      // For other conflicts each computer keeps its own copy in place.
      return;
    }
    const head = heads[0]!;
    const localHead = this.state.localHeadByFile[file.id];
    let localExists = false;
    let localHash: string | null = null;
    try {
      const stats = await lstat(localPath);
      if (stats.isFile()) {
        localExists = true;
        localHash = hashContent(new Uint8Array(await readFile(localPath)));
      }
    } catch {
      localExists = false;
    }

    const localHeadVersion = localHead
      ? versions.find((version) => version.id === localHead) ?? null
      : null;

    // A local file is safe to replace only when its bytes match a version we
    // already know: the local head, a head, or a parent of a head (as happens
    // right after an automatic merge). Anything else is an unsent local edit
    // and must never be overwritten.
    const parentContentHashes = new Set<string>();
    for (const candidate of heads) {
      for (const parentId of candidate.parentVersionIds) {
        const parent = versions.find((version) => version.id === parentId);
        if (parent && !parent.deleted) parentContentHashes.add(parent.contentHash);
      }
    }
    const localMatchesKnownContent = Boolean(
      localHash &&
        ((localHeadVersion && !localHeadVersion.deleted && localHeadVersion.contentHash === localHash) ||
          heads.some((candidate) => !candidate.deleted && candidate.contentHash === localHash) ||
          parentContentHashes.has(localHash)),
    );
    if (localExists && localHash && !localMatchesKnownContent) {
      return;
    }

    if (head.deleted) {
      if (localExists && (localMatchesKnownContent || !localHash)) {
        await rm(localPath, { force: true }).catch(() => undefined);
      }
      this.state.localHeadByFile[file.id] = head.id;
      return;
    }
    if (localExists && localHash === head.contentHash) {
      this.state.localHeadByFile[file.id] = head.id;
      return;
    }
    if (localExists && localHash !== null && localHash !== head.contentHash && !localMatchesKnownContent) {
      return;
    }
    await this.writeSyncFileContent(item, file, head, localPath);
    this.state.localHeadByFile[file.id] = head.id;
  }

  private async writeSyncFileContent(
    item: ItemRecord,
    file: FileRecord,
    version: VersionRecord,
    localPath: string,
  ): Promise<void> {
    if (!this.vaultKey) return;
    const content = await this.readVersionContent(version);
    await this.writeFileAtomically(localPath, content, item);
    void file;
  }

  private async writeFileAtomically(
    destination: string,
    content: Uint8Array,
    item?: ItemRecord,
  ): Promise<void> {
    const dir = path.dirname(destination);
    await mkdir(dir, { recursive: true });
    const temp = path.join(dir, `.elfsync-sync-${randomId('', 6)}.tmp`);
    try {
      await writeFile(temp, content);
      try {
        await rename(temp, destination);
      } catch (error) {
        // Windows rename over an existing file can fail; replace with backup rollback.
        const code = errorCode(error);
        if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
          const backup = `${destination}.elfsync-old-${randomId('', 4)}.tmp`;
          let backedUp = false;
          try {
            await rename(destination, backup);
            backedUp = true;
          } catch {
            backedUp = false;
          }
          try {
            await rename(temp, destination);
            if (backedUp) await rm(backup, { force: true }).catch(() => undefined);
          } catch (secondError) {
            if (backedUp) await rename(backup, destination).catch(() => undefined);
            throw secondError;
          }
        } else {
          throw error;
        }
      }
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
    void item;
  }

  private async readVersionContent(version: VersionRecord): Promise<Uint8Array> {
    this.requireUnlocked();
    if (version.deleted || !version.storageId || !version.objectId || !version.objectPath) {
      throw new ObjectIntegrityError('malformed', 'This version has no encrypted content');
    }
    const bytes = await this.storage.get(version.storageId);
    const { content } = decryptFileObject(this.vaultKey!, bytes, {
      objectId: version.objectId,
      path: version.objectPath,
    });
    if (hashContent(content) !== version.contentHash) {
      throw new ObjectIntegrityError('hash_mismatch', 'Content hash does not match the version record');
    }
    return content;
  }

  getLinkableSyncItems(): LinkableSyncItem[] {
    return this.state.items
      .filter(
        (item) =>
          item.mode === 'sync' &&
          item.active &&
          !this.state.removedItemIds[item.id] &&
          !item.localPaths[this.state.localDeviceId],
      )
      .map((item) => ({
        itemId: item.id,
        name: item.name,
        remoteBase: item.remoteBase,
        fileCount: this.state.files.filter((file) => file.itemId === item.id && !this.state.removedFileIds[file.id])
          .length,
        ownerDeviceName: this.state.devices[item.ownerDeviceId]?.name ?? 'another-PC',
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async planLinkSyncItem(itemId: string, localPathInput: string): Promise<LinkSyncPlan> {
    this.requireUnlocked();
    const item = this.getItemOrThrow(itemId);
    if (item.mode !== 'sync') throw new Error('Only Sync items can be linked on another computer');
    const localPath = path.resolve(localPathInput);
    const rootDir = item.type === 'folder' ? localPath : path.dirname(localPath);
    const conflicts: LinkConflict[] = [];
    let activeFiles = 0;
    for (const file of this.state.files.filter((entry) => entry.itemId === itemId && !this.state.removedFileIds[entry.id])) {
      const heads = headsForFile(this.state, file.id);
      if (heads.length !== 1 || heads[0]!.deleted) continue;
      const head = heads[0]!;
      activeFiles += 1;
      let destination: string;
      if (item.type === 'file') {
        destination = path.join(rootDir, path.basename(localPath));
      } else {
        destination = path.join(rootDir, ...file.relativePath.split('/'));
      }
      try {
        const stats = await lstat(destination);
        if (!stats.isFile()) {
          conflicts.push({
            relativePath: file.relativePath,
            localPath: destination,
            localHash: '',
            remoteHash: head.contentHash,
          });
          continue;
        }
        const localHash = hashContent(new Uint8Array(await readFile(destination)));
        if (localHash !== head.contentHash) {
          conflicts.push({
            relativePath: file.relativePath,
            localPath: destination,
            localHash,
            remoteHash: head.contentHash,
          });
        }
      } catch {
        // Missing local file will simply be downloaded.
      }
    }
    return { itemId, localPath, activeFiles, conflicts };
  }

  async linkSyncItem(
    itemId: string,
    localPathInput: string,
    options: { onExisting?: 'ask' | 'overwrite' | 'keep_both' | 'skip' } = {},
  ): Promise<LinkSyncResult> {
    this.requireUnlocked();
    const policy = options.onExisting ?? 'ask';
    const item = this.getItemOrThrow(itemId);
    const plan = await this.planLinkSyncItem(itemId, localPathInput);
    if (plan.conflicts.length > 0 && policy === 'ask') {
      return { needsDecision: true, conflicts: plan.conflicts, item: null };
    }
    const localPath = plan.localPath;
    const rootDir = item.type === 'folder' ? localPath : path.dirname(localPath);
    const nowIso = this.now().toISOString();
    const next: ItemRecord = {
      ...item,
      localPaths: { ...item.localPaths, [this.state.localDeviceId]: localPath },
      updatedAt: nowIso,
    };
    const restoreWasRunning = this.restoreInProgress;
    this.restoreInProgress = true;
    try {
      // Pause background scans while the local path is visible but the
      // baseline files are still being written, or a scan could enqueue a
      // deletion for files that are about to appear.
      applyRemoteOp(this.state, { type: 'upsertItem', item: next });
      this.enqueueRecordJob(itemId, [{ type: 'upsertItem', item: next }]);

      for (const file of this.state.files.filter((entry) => entry.itemId === itemId && !this.state.removedFileIds[entry.id])) {
        const heads = headsForFile(this.state, file.id);
        if (heads.length !== 1 || heads[0]!.deleted) continue;
        const head = heads[0]!;
        const destination = path.join(rootDir, ...file.relativePath.split('/'));
        let existing = false;
        let existingHash: string | null = null;
        try {
          const stats = await lstat(destination);
          if (stats.isFile()) {
            existing = true;
            existingHash = hashContent(new Uint8Array(await readFile(destination)));
          }
        } catch {
          existing = false;
        }
        if (existing && existingHash !== head.contentHash) {
          if (policy === 'overwrite') {
            await this.writeSyncFileContent(item, file, head, destination);
            this.state.localHeadByFile[file.id] = head.id;
          } else if (policy === 'keep_both') {
            const ext = path.extname(destination);
            const base = path.basename(destination, ext);
            let index = 1;
            let copy = path.join(path.dirname(destination), `${base} (local copy ${index})${ext}`);
            while (existsSync(copy)) {
              index += 1;
              copy = path.join(path.dirname(destination), `${base} (local copy ${index})${ext}`);
            }
            await rename(destination, copy);
            await this.writeSyncFileContent(item, file, head, destination);
            this.state.localHeadByFile[file.id] = head.id;
          } else {
            // Keep the existing local file untouched. Its localHead stays unset
            // so a later local edit becomes a conflict/merge rather than an
            // overwrite; remote content is not forced over it.
            delete this.state.localHeadByFile[file.id];
          }
        } else {
          this.state.localHeadByFile[file.id] = head.id;
          if (!existing) await this.writeSyncFileContent(item, file, head, destination);
        }
      }
      await this.persist();
      await this.processQueue().catch(() => undefined);
    } finally {
      this.restoreInProgress = restoreWasRunning;
    }
    await this.startWatcherForItem(next);
    return { needsDecision: false, conflicts: plan.conflicts, item: this.toItemView(next) };
  }

  private async resolveSyncConflicts(): Promise<void> {
    if (!this.vaultKey) return;
    // Work on a copy of the files; resolving may add a conflict-copy file.
    for (const file of [...this.state.files]) {
      const item = this.state.items.find((entry) => entry.id === file.itemId);
      if (!item || item.mode !== 'sync' || this.state.removedFileIds[file.id]) continue;
      const versions = versionsForFile(this.state, file.id);
      const heads = getHeads(versions);
      if (heads.length <= 1) continue;
      const activeHeads = heads.filter((head) => !head.deleted);
      const deletedHeads = heads.filter((head) => head.deleted);
      if (activeHeads.length > 0 && deletedHeads.length > 0) continue; // needs user decision
      if (deletedHeads.length === heads.length) {
        // Concurrent deletes from the same base are identical; make a tombstone
        // resolution only if a single actor needs to collapse the graph.
      }
      const actorDeviceId = [...heads].map((head) => head.deviceId).sort()[0];
      if (actorDeviceId !== this.state.localDeviceId) continue;

      if (activeHeads.length > 1 && activeHeads.every((head) => head.contentHash === activeHeads[0]!.contentHash)) {
        const winner = activeHeads[0]!;
        const content = await this.readVersionContent(winner);
        await this.createResolutionVersion(item, file, {
          content,
          parents: heads.map((head) => head.id),
          baseVersionId: null,
          kind: 'resolution',
        });
        continue;
      }

      if (activeHeads.length > 1) {
        const base = findCommonBase(versions, activeHeads);
        let mergedCleanly = false;
        if (base && !base.deleted) {
          try {
            const [baseContent, aContent, bContent] = await Promise.all([
              this.readVersionContent(base),
              this.readVersionContent(activeHeads[0]!),
              this.readVersionContent(activeHeads[1]!),
            ]);
            if (isProbablyText(baseContent) && isProbablyText(aContent) && isProbablyText(bContent)) {
              const baseText = new TextDecoder().decode(baseContent);
              const aText = new TextDecoder().decode(aContent);
              const bText = new TextDecoder().decode(bContent);
              const merged = mergeText(baseText, aText, bText);
              if (merged.clean) {
                await this.createResolutionVersion(item, file, {
                  content: utf8(merged.result),
                  parents: [activeHeads[0]!.id, activeHeads[1]!.id],
                  baseVersionId: base.id,
                  kind: 'merge',
                  mergeOf: [activeHeads[0]!.id, activeHeads[1]!.id],
                });
                mergedCleanly = true;
              }
            }
          } catch {
            mergedCleanly = false;
          }
        }
        if (mergedCleanly) continue;
        if (base && !base.deleted) {
          try {
            const [baseContent, aContent, bContent] = await Promise.all([
              this.readVersionContent(base),
              this.readVersionContent(activeHeads[0]!),
              this.readVersionContent(activeHeads[1]!),
            ]);
            if (isProbablyText(baseContent) && isProbablyText(aContent) && isProbablyText(bContent)) {
              // Same-line conflict: each computer keeps its own copy; user decides.
              continue;
            }
          } catch {
            // Missing base content falls through to keep-both.
          }
        }
        // Binary or base unavailable: keep both copies automatically.
        await this.keepBothCopies(item, file, activeHeads[0]!, activeHeads[1]!, base);
      }
    }
  }

  private async createResolutionVersion(
    item: ItemRecord,
    file: FileRecord,
    params: {
      content: Uint8Array;
      parents: string[];
      baseVersionId: string | null;
      kind: VersionKind;
      mergeOf?: string[];
      deleted?: boolean;
    },
  ): Promise<VersionRecord | null> {
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const version: VersionRecord = {
      id: randomId('ver'),
      fileId: file.id,
      itemId: item.id,
      deviceId: this.state.localDeviceId,
      parentVersionIds: params.parents,
      baseVersionId: params.baseVersionId,
      contentHash: params.deleted ? '' : hashContent(params.content),
      size: params.deleted ? 0 : params.content.length,
      modifiedTime: nowIso,
      createdAt: nowIso,
      deleted: params.deleted ?? false,
      objectId: params.deleted ? null : randomId('obj'),
      storageId: null,
      objectPath: params.deleted ? null : currentObjectPath(item, file.relativePath),
      versionGroupId: `${file.id}:${nowDate.getTime()}:res`,
      windowStart: nowIso,
      kind: params.kind,
      ...(params.mergeOf ? { mergeOf: params.mergeOf } : {}),
    };
    const job = await this.enqueueVersionJob({
      item,
      file,
      version,
      content: params.deleted ? undefined : params.content,
    });
    if (!job) return null;
    await this.processQueue().catch(() => undefined);
    // If still queued (offline), wait for a later retry; local file is not
    // updated until the record is committed.
    const committed = this.state.versions.some((entry) => entry.id === version.id);
    if (committed && this.isSyncLinkedHere(item)) {
      await this.materializeSyncFile(item, file).catch(() => undefined);
    }
    return job.version ?? null;
  }

  private async keepBothCopies(
    item: ItemRecord,
    file: FileRecord,
    headA: VersionRecord,
    headB: VersionRecord,
    base: VersionRecord | null,
  ): Promise<void> {
    const sorted = [headA, headB].sort((a, b) => a.id.localeCompare(b.id));
    const winner = sorted[0]!;
    const loser = sorted[1]!;
    const winnerContent = await this.readVersionContent(winner);
    const loserContent = await this.readVersionContent(loser);
    const loserDevice = this.state.devices[loser.deviceId] ?? {
      id: loser.deviceId,
      name: 'another-PC',
      createdAt: loser.createdAt,
      lastSeen: loser.createdAt,
      latestRecordNo: 0,
    };

    let copyRelative = conflictCopyRelativePath(
      file.relativePath,
      loserDevice.name,
      loser.createdAt,
      0,
    );
    let copyNumber = 0;
    while (
      this.state.files.some((entry) => entry.itemId === item.id && entry.relativePath === copyRelative)
    ) {
      copyNumber += 1;
      copyRelative = conflictCopyRelativePath(file.relativePath, loserDevice.name, loser.createdAt, copyNumber);
    }
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const copyFile: FileRecord = {
      id: randomId('file'),
      itemId: item.id,
      relativePath: copyRelative,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const copyVersion: VersionRecord = {
      id: randomId('ver'),
      fileId: copyFile.id,
      itemId: item.id,
      deviceId: this.state.localDeviceId,
      parentVersionIds: [],
      baseVersionId: null,
      contentHash: loser.contentHash,
      size: loser.size,
      modifiedTime: loser.modifiedTime,
      createdAt: nowIso,
      deleted: false,
      objectId: randomId('obj'),
      storageId: null,
      objectPath: currentObjectPath(item, copyRelative),
      versionGroupId: `${copyFile.id}:${nowDate.getTime()}`,
      windowStart: nowIso,
      kind: 'conflict-copy',
      fromVersionId: loser.id,
    };
    const copyJob = await this.enqueueVersionJob({
      item,
      file: copyFile,
      newFile: copyFile,
      version: copyVersion,
      content: loserContent,
    });
    if (copyJob) await this.processQueue().catch(() => undefined);

    // Original file resolves to the winner while keeping both histories.
    await this.createResolutionVersion(item, file, {
      content: winnerContent,
      parents: [headA.id, headB.id],
      baseVersionId: base?.id ?? null,
      kind: 'resolution',
    });
    // Materialise both copies on this computer if the item is linked here.
    if (this.isSyncLinkedHere(item)) {
      const originalPath = this.localPathForFile(item, file);
      if (originalPath) {
        await this.writeFileAtomically(originalPath, winnerContent, item);
        this.state.localHeadByFile[file.id] =
          headsForFile(this.state, file.id)[0]?.id ?? this.state.localHeadByFile[file.id] ?? '';
      }
      const copyPath = this.localPathForFile(item, copyFile);
      if (copyPath) {
        await this.writeFileAtomically(copyPath, loserContent, item);
        const copyHeads = headsForFile(this.state, copyFile.id);
        if (copyHeads[0]) this.state.localHeadByFile[copyFile.id] = copyHeads[0].id;
      }
    }
    await this.persist();
  }

  private conflictIdFor(fileId: string, headIds: string[]): string {
    return `conf_${fileId}_${[...headIds].sort().join('_')}`;
  }

  private getDecisionConflicts(): Array<{
    file: FileRecord;
    item: ItemRecord;
    heads: VersionRecord[];
    base: VersionRecord | null;
    kind: 'text' | 'delete-edit';
    ours: VersionRecord;
    theirs: VersionRecord;
  }> {
    const results: Array<{
      file: FileRecord;
      item: ItemRecord;
      heads: VersionRecord[];
      base: VersionRecord | null;
      kind: 'text' | 'delete-edit';
      ours: VersionRecord;
      theirs: VersionRecord;
    }> = [];
    for (const file of this.state.files) {
      if (this.state.removedFileIds[file.id]) continue;
      const item = this.state.items.find((entry) => entry.id === file.itemId);
      if (!item || item.mode !== 'sync') continue;
      const versions = versionsForFile(this.state, file.id);
      const heads = getHeads(versions);
      if (heads.length < 2) continue;
      const active = heads.filter((head) => !head.deleted);
      const deleted = heads.filter((head) => head.deleted);
      if (active.length > 0 && deleted.length > 0) {
        // The edited version stays kept; the user decides whether to keep it
        // or accept the deletion.
        results.push({
          file,
          item,
          heads,
          base: findCommonBase(versions, heads),
          kind: 'delete-edit',
          ours: active[0]!,
          theirs: deleted[0]!,
        });
        continue;
      }
      if (active.length < 2) continue;
      if (active.every((head) => head.contentHash === active[0]!.contentHash)) continue;
      const base = findCommonBase(versions, active);
      if (!base || base.deleted) continue; // binary/no-base is kept both automatically
      const localHead = heads.find((head) => head.id === this.state.localHeadByFile[file.id]);
      const ours = localHead ?? active[0]!;
      const theirs = active.find((head) => head.id !== ours.id) ?? active[1]!;
      results.push({
        file,
        item,
        heads,
        base,
        kind: 'text',
        ours,
        theirs,
      });
    }
    return results;
  }

  getConflicts(): ConflictSummary[] {
    try {
      return this.getDecisionConflicts().map((entry) => {
        const other = entry.kind === 'delete-edit' ? entry.theirs : entry.theirs;
        const otherDevice = this.state.devices[other.deviceId];
        return {
          id: this.conflictIdFor(entry.file.id, entry.heads.map((head) => head.id)),
          fileId: entry.file.id,
          itemId: entry.file.itemId,
          relativePath: entry.file.relativePath,
          kind: entry.kind,
          oursVersionId: entry.ours.id,
          theirsVersionId: entry.theirs.id,
          otherDeviceName: otherDevice?.name ?? 'another-PC',
          createdAt: entry.ours.createdAt,
        };
      });
    } catch {
      return [];
    }
  }

  async getConflictDetail(conflictId: string): Promise<ConflictDetail> {
    const entry = this.getDecisionConflicts().find(
      (item) => this.conflictIdFor(item.file.id, item.heads.map((head) => head.id)) === conflictId,
    );
    if (!entry) throw new Error('That conflict is no longer open');
    const toSide = async (version: VersionRecord) => {
      const device = this.state.devices[version.deviceId];
      if (version.deleted) {
        return {
          versionId: version.id,
          deviceId: version.deviceId,
          deviceName: device?.name ?? 'another-PC',
          deleted: true,
          contentHash: version.contentHash,
          size: version.size,
          createdAt: version.createdAt,
          text: null,
          binary: false,
        };
      }
      const content = await this.readVersionContent(version);
      const binary = !isProbablyText(content);
      return {
        versionId: version.id,
        deviceId: version.deviceId,
        deviceName: device?.name ?? 'another-PC',
        deleted: false,
        contentHash: version.contentHash,
        size: version.size,
        createdAt: version.createdAt,
        text: binary ? null : new TextDecoder().decode(content),
        binary,
      };
    };
    const ours = await toSide(entry.ours);
    const theirs = await toSide(entry.theirs);
    const base = entry.base ? await toSide(entry.base) : null;
    let suggestedMerge: string | null = null;
    let canAutoMerge = false;
    if (
      entry.kind === 'text' &&
      ours.text !== null &&
      theirs.text !== null &&
      base?.text !== null &&
      base?.text !== undefined
    ) {
      const merged = mergeText(base.text, ours.text, theirs.text);
      canAutoMerge = merged.clean;
      suggestedMerge = merged.result;
    }
    const otherDevice = this.state.devices[entry.theirs.deviceId];
    return {
      id: conflictId,
      fileId: entry.file.id,
      itemId: entry.file.itemId,
      relativePath: entry.file.relativePath,
      kind: entry.kind,
      oursVersionId: entry.ours.id,
      theirsVersionId: entry.theirs.id,
      otherDeviceName: otherDevice?.name ?? 'another-PC',
      createdAt: entry.ours.createdAt,
      ours,
      theirs,
      base,
      suggestedMerge,
      canAutoMerge,
    };
  }

  async resolveConflict(
    conflictId: string,
    request: ConflictResolutionRequest,
  ): Promise<void> {
    this.requireUnlocked();
    const entry = this.getDecisionConflicts().find(
      (item) => this.conflictIdFor(item.file.id, item.heads.map((head) => head.id)) === conflictId,
    );
    if (!entry) throw new Error('That conflict is no longer open');
    let content: Uint8Array | null = null;
    let deleted = false;
    if (entry.kind === 'delete-edit') {
      if (request.choice === 'delete') {
        deleted = true;
      } else {
        const kept = entry.theirs.deleted ? entry.ours : entry.theirs;
        content = await this.readVersionContent(kept);
      }
    } else {
      if (request.choice === 'ours') {
        content = await this.readVersionContent(entry.ours);
      } else if (request.choice === 'theirs') {
        content = await this.readVersionContent(entry.theirs);
      } else if (request.choice === 'delete') {
        deleted = true;
      } else {
        if (request.content === undefined) {
          throw new Error('Provide the merged result before saving');
        }
        content = utf8(request.content);
      }
    }
    if (content && request.choice === 'merge') {
      // explicit content handled above; this branch is retained for clarity
    }
    const nowIso = this.now().toISOString();
    const version: VersionRecord = {
      id: randomId('ver'),
      fileId: entry.file.id,
      itemId: entry.file.itemId,
      deviceId: this.state.localDeviceId,
      parentVersionIds: entry.heads.map((head) => head.id),
      baseVersionId: entry.base?.id ?? null,
      contentHash: deleted ? '' : hashContent(content!),
      size: deleted ? 0 : content!.length,
      modifiedTime: nowIso,
      createdAt: nowIso,
      deleted,
      objectId: deleted ? null : randomId('obj'),
      storageId: null,
      objectPath: deleted ? null : currentObjectPath(entry.item, entry.file.relativePath),
      versionGroupId: `${entry.file.id}:${this.now().getTime()}:resolve`,
      windowStart: nowIso,
      kind: 'resolution',
    };
    const job = await this.enqueueVersionJob({
      item: entry.item,
      file: entry.file,
      version,
      content: deleted ? undefined : content!,
    });
    if (!job) throw new Error('Could not queue the conflict resolution');
    // Put the chosen result in the real file before the record commit emits a
    // snapshot that clears the conflict, so the UI never observes "resolved"
    // while the local file still has the old bytes.
    if (this.isSyncLinkedHere(entry.item)) {
      const localPath = this.localPathForFile(entry.item, entry.file);
      if (localPath) {
        if (deleted) await rm(localPath, { force: true }).catch(() => undefined);
        else await this.writeFileAtomically(localPath, content!, entry.item);
      }
    }
    await this.processQueue().catch(() => undefined);
    await this.persist();
  }

  // ---------------------------------------------------------------------
  // Restore and preview
  // ---------------------------------------------------------------------

  private versionLabel(version: VersionRecord): string {
    return version.kind;
  }

  getVersionViews(file: FileRecord): VersionView[] {
    const versions = versionsForFile(this.state, file.id);
    const heads = getHeads(versions);
    const headIds = new Set(heads.map((head) => head.id));
    return [...versions]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map((version) => ({
        id: version.id,
        createdAt: version.createdAt,
        size: version.size,
        contentHash: version.contentHash,
        deviceId: version.deviceId,
        deviceName: this.state.devices[version.deviceId]?.name ?? 'another-PC',
        deleted: version.deleted,
        isCurrent: headIds.has(version.id),
        kind: version.kind,
        versionGroupId: version.versionGroupId,
      }));
  }

  async browseBackup(): Promise<RestoreBrowseEntry[]> {
    await this.purgeExpiredDeleted().catch(() => undefined);
    const entries: RestoreBrowseEntry[] = [];
    for (const file of this.state.files) {
      if (this.state.removedFileIds[file.id]) continue;
      const item = this.state.items.find((entry) => entry.id === file.itemId);
      if (!item || this.state.removedItemIds[item.id]) continue;
      const versions = versionsForFile(this.state, file.id);
      const heads = getHeads(versions);
      const deletedAt = fileDeletedAtFromHeads(heads);
      const current =
        heads.length === 1
          ? heads[0]!
          : heads.find((head) => head.id === this.state.localHeadByFile[file.id]) ??
            heads.find((head) => !head.deleted) ??
            heads[0] ??
            null;
      const originalRoot = item.originalRoot;
      const originalPath = originalAbsolutePath(item, file.relativePath);
      entries.push({
        fileId: file.id,
        itemId: item.id,
        itemName: item.name,
        mode: item.mode,
        relativePath: file.relativePath,
        originalRoot,
        originalPath,
        deleted: Boolean(deletedAt),
        deletedAt,
        currentVersionId: current && !current.deleted ? current.id : null,
        contentHash: current && !current.deleted ? current.contentHash : null,
        size: current && !current.deleted ? current.size : 0,
        modifiedTime: current && !current.deleted ? current.modifiedTime : null,
        versions: this.getVersionViews(file),
      });
    }
    entries.sort((a, b) => a.originalPath.localeCompare(b.originalPath) || a.fileId.localeCompare(b.fileId));
    return entries;
  }

  private versionById(versionId: string): VersionRecord {
    const version = this.state.versions.find((entry) => entry.id === versionId);
    if (!version) throw new Error('That version is no longer available');
    return version;
  }

  private previousUsableVersion(fileId: string, failedVersion: VersionRecord): VersionRecord | null {
    const versions = versionsForFile(this.state, fileId)
      .filter((version) => version.id !== failedVersion.id && !version.deleted && version.storageId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return versions[0] ?? null;
  }

  private resolveCurrentVersionForFile(file: FileRecord, requestedVersionId?: string): VersionRecord | null {
    if (requestedVersionId) {
      return this.versionById(requestedVersionId);
    }
    const versions = versionsForFile(this.state, file.id);
    const heads = getHeads(versions);
    if (heads.length === 1) {
      if (!heads[0]!.deleted) return heads[0]!;
      // A deleted file selected for restore uses its latest surviving version.
      const usable = versions
        .filter((version) => !version.deleted && version.storageId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return usable[0] ?? null;
    }
    const local = heads.find((head) => head.id === this.state.localHeadByFile[file.id]);
    return local ?? heads.find((head) => !head.deleted) ?? heads[0] ?? null;
  }

  async previewVersion(versionId: string): Promise<{ text: string | null; binary: boolean; size: number; hash: string; contentBase64: string | null }> {
    this.requireUnlocked();
    const version = this.versionById(versionId);
    if (version.deleted) {
      return { text: null, binary: false, size: 0, hash: '', contentBase64: null };
    }
    const content = await this.readVersionContent(version);
    const binary = !isProbablyText(content);
    return {
      text: binary ? null : new TextDecoder().decode(content),
      binary,
      size: content.length,
      hash: hashContent(content),
      contentBase64: binary ? encodeBase64(content) : null,
    };
  }

  private async restoreOne(
    file: FileRecord,
    item: ItemRecord,
    version: VersionRecord,
    destination: string,
    policy: 'replace' | 'keep_both' | 'skip',
  ): Promise<{ result?: RestoreRestored; skipped?: RestoreIssue; failed?: RestoreIssue }> {
    if (version.deleted) {
      return {
        skipped: { fileId: file.id, versionId: version.id, path: destination, reason: 'deleted' },
      };
    }
    let existing = false;
    try {
      const stats = await lstat(destination);
      existing = true;
      if (stats.isDirectory()) {
        return {
          failed: {
            fileId: file.id,
            versionId: version.id,
            path: destination,
            reason: 'A folder already exists at this path',
          },
        };
      }
    } catch {
      existing = false;
    }

    // Decrypt and verify before touching the destination.
    let content: Uint8Array;
    try {
      content = await this.readVersionContent(version);
    } catch (error) {
      const previous = this.previousUsableVersion(file.id, version);
      const reason =
        error instanceof ObjectIntegrityError
          ? `Integrity check failed (${error.code}); refusing to restore this version`
          : `Could not restore this version: ${error instanceof Error ? error.message : 'unknown error'}`;
      this.addActivity('error', 'error', `Refused to restore ${file.relativePath}: ${reason}`, {
        itemId: item.id,
        relativePath: file.relativePath,
      });
      return {
        failed: {
          fileId: file.id,
          versionId: version.id,
          path: destination,
          reason,
          ...(previous ? { previousVersionId: previous.id } : {}),
        },
      };
    }

    // A destination that already has the same content is left untouched.
    if (existing && policy !== 'replace') {
      try {
        const existingBytes = new Uint8Array(await readFile(destination));
        if (hashContent(existingBytes) === hashContent(content)) {
          return {
            result: {
              fileId: file.id,
              versionId: version.id,
              path: destination,
              contentHash: hashContent(content),
              reusedExisting: true,
            },
          };
        }
      } catch {
        // treat as a conflict below
      }
      if (policy === 'skip') {
        return {
          skipped: {
            fileId: file.id,
            versionId: version.id,
            path: destination,
            reason: 'A different file already exists',
          },
        };
      }
    }

    let finalPath = destination;
    if (existing && policy === 'keep_both') {
      finalPath = availableCopyPath(destination);
    }

    const dir = path.dirname(finalPath);
    try {
      await mkdir(dir, { recursive: true });
      const temp = path.join(dir, `.elfsync-restore-${randomId('', 6)}.tmp`);
      await writeFile(temp, content);
      // Verify the temp copy before replacing anything.
      const verify = new Uint8Array(await readFile(temp));
      if (hashContent(verify) !== version.contentHash) {
        await rm(temp, { force: true }).catch(() => undefined);
        const previous = this.previousUsableVersion(file.id, version);
        return {
          failed: {
            fileId: file.id,
            versionId: version.id,
            path: destination,
            reason: 'Temporary copy failed its hash check',
            ...(previous ? { previousVersionId: previous.id } : {}),
          },
        };
      }
      let backupPath: string | null = null;
      if (existing && policy === 'replace') {
        backupPath = `${finalPath}.elfsync-old-${randomId('', 4)}.tmp`;
        try {
          await chmod(finalPath, 0o666).catch(() => undefined);
          await rename(finalPath, backupPath);
        } catch {
          backupPath = null;
        }
      }
      try {
        await rename(temp, finalPath);
      } catch (error) {
        if (backupPath) await rename(backupPath, finalPath).catch(() => undefined);
        await rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
      if (backupPath) await rm(backupPath, { force: true }).catch(() => undefined);
      return {
        result: {
          fileId: file.id,
          versionId: version.id,
          path: finalPath,
          contentHash: version.contentHash,
          reusedExisting: false,
        },
      };
    } catch (error) {
      const previous = this.previousUsableVersion(file.id, version);
      return {
        failed: {
          fileId: file.id,
          versionId: version.id,
          path: destination,
          reason: `Could not write the restored file: ${error instanceof Error ? error.message : 'unknown error'}`,
          ...(previous ? { previousVersionId: previous.id } : {}),
        },
      };
    }
  }

  planRestoreRoots(originalRoots: string[], homeDir: string, username?: string): Record<string, string> {
    const mappings: Record<string, string> = {};
    for (const root of new Set(originalRoots)) {
      const proposed = suggestMappedRoot(root, homeDir, username);
      mappings[root] = proposed;
    }
    return mappings;
  }

  async restore(request: RestoreRequest): Promise<RestoreSummary> {
    this.requireUnlocked();
    const summary: RestoreSummary = {
      restored: [],
      skipped: [],
      failed: [],
      needsDecision: [],
    };
    const policy = request.conflictPolicy ?? 'ask';
    if (request.mode === 'download' && !request.targetDir) {
      throw new Error('Choose a folder for the downloaded files');
    }

    const work: Array<{
      file: FileRecord;
      item: ItemRecord;
      version: VersionRecord;
      destination: string;
      downloadRelative?: string;
    }> = [];

    if (request.mode === 'quick_all') {
      for (const file of this.state.files) {
        if (this.state.removedFileIds[file.id]) continue;
        const item = this.state.items.find((entry) => entry.id === file.itemId);
        if (!item) continue;
        const versions = versionsForFile(this.state, file.id);
        const heads = getHeads(versions);
        if (heads.length !== 1 || heads[0]!.deleted) continue; // deleted files excluded unless selected
        const destination = restoreDestination(item.originalRoot, file.relativePath, request.rootMappings);
        work.push({ file, item, version: heads[0]!, destination });
      }
    } else {
      const selections = request.selections ?? [];
      for (const selection of selections) {
        const file = this.state.files.find((entry) => entry.id === selection.fileId);
        if (!file) {
          summary.failed.push({
            fileId: selection.fileId,
            path: '',
            reason: 'File is no longer in the backup',
          });
          continue;
        }
        const item = this.state.items.find((entry) => entry.id === file.itemId);
        if (!item) {
          summary.failed.push({
            fileId: file.id,
            path: '',
            reason: 'Protected item is no longer in the backup',
          });
          continue;
        }
        const version = this.resolveCurrentVersionForFile(file, selection.versionId);
        if (!version) {
          summary.skipped.push({
            fileId: file.id,
            path: originalAbsolutePath(item, file.relativePath),
            reason: 'deleted',
          });
          continue;
        }
        if (version.deleted) {
          summary.skipped.push({
            fileId: file.id,
            versionId: version.id,
            path: originalAbsolutePath(item, file.relativePath),
            reason: 'deleted',
          });
          continue;
        }
        const destination =
          request.mode === 'download'
            ? path.join(request.targetDir!, ...normalizeRelativePath(file.relativePath).split('/'))
            : restoreDestination(item.originalRoot, file.relativePath, request.rootMappings);
        work.push({ file, item, version, destination });
      }
    }

    // Detect existing destinations before writing anything when policy is "ask".
    if (policy === 'ask') {
      for (const entry of work) {
        try {
          const exists = await lstat(entry.destination);
          if (exists.isFile()) {
            const existingBytes = new Uint8Array(await readFile(entry.destination));
            const targetContent = await this.readVersionContent(entry.version).catch(() => null);
            if (!targetContent || hashContent(existingBytes) !== hashContent(targetContent)) {
              summary.needsDecision.push({
                path: entry.destination,
                fileId: entry.file.id,
                versionId: entry.version.id,
              });
            }
          } else {
            summary.needsDecision.push({
              path: entry.destination,
              fileId: entry.file.id,
              versionId: entry.version.id,
            });
          }
        } catch {
          // no existing file
        }
      }
      if (summary.needsDecision.length > 0) {
        return summary;
      }
    }

    const restoreWasRunning = this.restoreInProgress;
    this.restoreInProgress = true;
    try {
      for (const entry of work) {
        const effectivePolicy =
          request.perFilePolicy?.[entry.destination] ??
          request.perFilePolicy?.[entry.file.id] ??
          (policy === 'ask' ? 'replace' : policy);
        const outcome = await this.restoreOne(
          entry.file,
          entry.item,
          entry.version,
          entry.destination,
          effectivePolicy,
        );
        if (outcome.result) {
          summary.restored.push(outcome.result);
          this.addActivity('restore', 'success', `Restored ${entry.file.relativePath}`, {
            itemId: entry.item.id,
            relativePath: entry.file.relativePath,
          });
        }
        if (outcome.skipped) summary.skipped.push(outcome.skipped);
        if (outcome.failed) summary.failed.push(outcome.failed);
      }
    } finally {
      this.restoreInProgress = restoreWasRunning;
    }

    // Only after the whole restore finishes do local watchers/scanners resume.
    if (request.mode !== 'download' && summary.restored.length > 0) {
      this.state.suppressMassDamageUntil = new Date(
        this.now().getTime() + this.state.settings.massDamageWindowMinutes * 60 * 1000,
      ).toISOString();
      await this.persist();
      await this.reconcileAll().catch(() => undefined);
      await this.processQueue().catch(() => undefined);
    } else {
      await this.persist();
    }
    return summary;
  }

  // ---------------------------------------------------------------------
  // Views, settings and maintenance
  // ---------------------------------------------------------------------

  private itemHasConflict(itemId: string): number {
    return this.getConflicts().filter((conflict) => conflict.itemId === itemId).length;
  }

  private computeItemLastBackupAt(itemId: string): string | null {
    const versions = this.state.versions.filter((version) => version.itemId === itemId);
    if (versions.length === 0) return null;
    return versions
      .map((version) => version.createdAt)
      .sort()
      .at(-1) ?? null;
  }

  private computeItemStatus(item: ItemRecord): ItemStatus {
    const itemId = item.id;
    if (this.state.pausedGlobal || this.state.issues.diskFull) return 'paused';
    if (this.state.itemPauseReasons[itemId]) return 'paused';
    if (this.itemHasConflict(itemId) > 0) return 'conflict';
    const jobs = this.state.uploadQueue.filter((job) => job.itemId === itemId);
    if (jobs.some((job) => job.lastErrorKind === 'full' || job.lastErrorKind === 'invalid' || job.lastErrorKind === 'unsupported')) {
      return 'error';
    }
    if (this.state.itemErrors[itemId]) return 'error';
    if (jobs.length > 0) {
      if (
        jobs.some(
          (job) =>
            job.lastErrorKind === 'offline' ||
            job.lastErrorKind === 'rate_limited' ||
            job.lastErrorKind === 'unauthorized',
        )
      ) {
        return 'waiting_for_connection';
      }
      return 'uploading';
    }
    if (this.state.issues.rootIssue) return 'paused';
    return 'backed_up';
  }

  private toItemView(item: ItemRecord): ItemView {
    const fileCount = this.state.files.filter((file) => {
      if (file.itemId !== item.id) return false;
      const heads = headsForFile(this.state, file.id);
      return heads.length === 0 || heads.some((head) => !head.deleted);
    }).length;
    const view: ItemView = {
      id: item.id,
      type: item.type,
      name: item.name,
      path: item.localPaths[this.state.localDeviceId] ?? item.originalRoot,
      mode: item.mode,
      status: this.computeItemStatus(item),
      lastBackupAt: this.computeItemLastBackupAt(item.id),
      fileCount,
      paused: Boolean(this.state.itemPauseReasons[item.id]),
      conflictCount: this.itemHasConflict(item.id),
      ignoreRules: item.ignoreRules,
      remoteBase: item.remoteBase,
      ownerDeviceId: item.ownerDeviceId,
      active: item.active,
      createdAt: item.createdAt,
    };
    const reason = this.state.itemPauseReasons[item.id];
    if (reason) view.pauseReason = reason;
    if (this.state.itemErrors[item.id]) view.error = this.state.itemErrors[item.id];
    return view;
  }

  getItems(): ItemView[] {
    return this.state.items
      .filter((item) => {
        if (this.state.removedItemIds[item.id]) return false;
        if (!item.active) return false;
        return Boolean(item.localPaths[this.state.localDeviceId]) || item.ownerDeviceId === this.state.localDeviceId;
      })
      .map((item) => this.toItemView(item))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getItemView(itemId: string): ItemView | null {
    const item = this.state.items.find((entry) => entry.id === itemId);
    return item ? this.toItemView(item) : null;
  }

  getItemDetail(itemId: string): ItemDetailView | null {
    const item = this.state.items.find((entry) => entry.id === itemId);
    if (!item) return null;
    const files = this.state.files
      .filter((file) => file.itemId === itemId && !this.state.removedFileIds[file.id])
      .map((file) => {
        const versions = versionsForFile(this.state, file.id);
        const heads = getHeads(versions);
        const deletedAt = fileDeletedAtFromHeads(heads);
        const current = this.resolveCurrentVersionForFile(file);
        return {
          fileId: file.id,
          relativePath: file.relativePath,
          deleted: Boolean(deletedAt),
          deletedAt,
          currentVersionId: current && !current.deleted ? current.id : null,
          currentHash: current && !current.deleted ? current.contentHash : null,
          size: current && !current.deleted ? current.size : 0,
          modifiedTime: current && !current.deleted ? current.modifiedTime : null,
          versions: this.getVersionViews(file),
        };
      })
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return {
      item: this.toItemView(item),
      files,
    };
  }

  getActivity(): ActivityEvent[] {
    return [...this.state.activity].reverse();
  }

  getSettings(): Settings {
    return { ...this.state.settings };
  }

  async updateSettings(partial: Partial<Settings>): Promise<Settings> {
    const next = { ...this.state.settings, ...partial };
    next.maxFileSizeBytes = Math.max(
      1024,
      Math.min(next.maxFileSizeBytes, next.maxFileSizeLimitBytes),
    );
    next.versionsToKeep = Math.max(1, Math.min(100, Math.round(next.versionsToKeep)));
    next.keepDeletedDays = Math.max(1, Math.round(next.keepDeletedDays));
    this.state.settings = next;
    await this.persist();
    return { ...next };
  }

  /** Restore an older version into the protected local file; the change is then backed up as a new current version. */
  async restoreVersionToLocal(versionId: string): Promise<RestoreSummary> {
    this.requireUnlocked();
    const version = this.versionById(versionId);
    const file = this.getFileOrThrow(version.fileId);
    const item = this.getItemOrThrow(version.itemId);
    const localItemPath = item.localPaths[this.state.localDeviceId];
    if (!localItemPath) throw new Error('This item has no local path on this computer');
    const root = item.type === 'folder' ? localItemPath : path.dirname(localItemPath);
    const destination =
      item.type === 'file'
        ? localItemPath
        : path.join(root, ...file.relativePath.split('/'));
    const summary: RestoreSummary = { restored: [], skipped: [], failed: [], needsDecision: [] };
    const outcome = await this.restoreOne(file, item, version, destination, 'replace');
    if (outcome.result) summary.restored.push(outcome.result);
    if (outcome.skipped) summary.skipped.push(outcome.skipped);
    if (outcome.failed) summary.failed.push(outcome.failed);
    if (summary.restored.length > 0) {
      summary.restored[0]!.path = destination;
      this.addActivity('restore', 'success', `Restored an older version of ${file.relativePath}`, {
        itemId: item.id,
        relativePath: file.relativePath,
      });
      this.state.suppressMassDamageUntil = new Date(
        this.now().getTime() + this.state.settings.massDamageWindowMinutes * 60 * 1000,
      ).toISOString();
      await this.persist();
      await this.reconcileItem(item.id).catch(() => undefined);
      await this.processQueue().catch(() => undefined);
    }
    return summary;
  }

  async checkMonthlyRestoreCheck(): Promise<{ checked: number; passed: number; failed: number }> {
    this.requireUnlocked();
    if (!this.state.settings.monthlyRestoreCheck) return { checked: 0, passed: 0, failed: 0 };
    const versions = this.state.versions.filter(
      (version) => !version.deleted && version.storageId && this.state.storageLocations[version.id],
    );
    const sample = versions.sort(() => Math.random() - 0.5).slice(0, 3);
    let passed = 0;
    let failed = 0;
    for (const version of sample) {
      try {
        await this.readVersionContent(version);
        passed += 1;
      } catch {
        failed += 1;
      }
    }
    this.addActivity(
      'info',
      failed > 0 ? 'error' : 'success',
      `Restore check: ${passed}/${sample.length} random files decrypted cleanly`,
    );
    this.notify({
      kind: 'restore_check',
      title: 'Monthly restore check finished',
      body:
        failed > 0
          ? `${failed} of ${sample.length} files failed. Check Activity for details.`
          : `${passed} random file(s) downloaded and decrypted successfully.`,
    });
    await this.persist();
    return { checked: sample.length, passed, failed };
  }

  async tick(): Promise<void> {
    if (this.shuttingDown || !this.isUnlocked() || this.tickBusy) return;
    this.tickBusy = true;
    try {
      const now = this.now();
      if (!this.state.pausedGlobal && !this.state.issues.rootIssue && !this.state.issues.destinationFull) {
        await this.processQueue().catch(() => undefined);
      }
      if (now.getTime() - new Date(this.state.lastReconcileAt ?? 0).getTime() >= this.reconcileIntervalMs) {
        await this.reconcileAll().catch(() => undefined);
      }
      if (
        this.state.items.some((item) => item.active && item.mode === 'sync') &&
        now.getTime() - new Date(this.state.lastPollAt ?? 0).getTime() >= this.syncPollMs
      ) {
        await this.pollRemote().catch(() => undefined);
      }
      this.checkStaleBackup();
    } finally {
      this.tickBusy = false;
    }
  }

  private checkStaleBackup(): void {
    if (!this.isUnlocked()) return;
    const items = this.getItems();
    if (items.length === 0) return;
    const latest = this.state.lastBackupAt;
    const reference = latest ? new Date(latest).getTime() : new Date(this.vaultDoc?.createdAt ?? this.now()).getTime();
    const age = this.now().getTime() - reference;
    const threshold = this.state.settings.notifyAfterHours * 60 * 60 * 1000;
    if (age < threshold) return;
    if (
      this.state.lastStaleNotifyAt &&
      this.now().getTime() - new Date(this.state.lastStaleNotifyAt).getTime() < threshold
    ) {
      return;
    }
    this.state.lastStaleNotifyAt = this.now().toISOString();
    this.addActivity('error', 'warn', `No backup has succeeded for ${this.state.settings.notifyAfterHours} hours`);
    this.notify({
      kind: 'stale_backup',
      title: 'No recent ElfSync backup',
      body: `No backup has succeeded for ${this.state.settings.notifyAfterHours} hours. Check your connection and sign-in.`,
    });
    void this.persist().catch(() => undefined);
  }

  getState(): EngineSnapshot {
    return this.getSnapshot();
  }

  private getProcessingFiles(): ProcessingFileView[] {
    const files: ProcessingFileView[] = [];
    const seen = new Set<string>();
    for (const job of this.state.uploadQueue) {
      if (job.kind !== 'upsert-version' || !job.version) continue;
      const file = this.state.files.find((entry) => entry.id === job.version!.fileId);
      const relativePath = job.newFile?.relativePath ?? file?.relativePath;
      if (!relativePath) continue;
      const key = `${job.itemId}\0${relativePath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const item = this.state.items.find((entry) => entry.id === job.itemId);
      const waiting =
        job.lastErrorKind === 'offline' ||
        job.lastErrorKind === 'rate_limited' ||
        job.lastErrorKind === 'unauthorized';
      const deleting = Boolean(job.version.deleted);
      const progress = deleting
        ? job.stage === 'queued'
          ? 0.2
          : job.stage === 'content-uploaded'
            ? 0.7
            : 0.9
        : job.stage === 'queued'
          ? 0.15
          : job.stage === 'content-uploaded'
            ? 0.65
            : 0.9;
      files.push({
        itemId: job.itemId,
        itemName: item?.name ?? 'Item',
        relativePath,
        progress,
        stage:
          job.stage === 'queued'
            ? 'queued'
            : job.stage === 'content-uploaded'
              ? 'uploaded'
              : 'saving',
        waiting,
        deleting,
      });
      if (files.length >= 30) break;
    }
    return files;
  }

  getSnapshot(): EngineSnapshot {
    const configured = this.isConfigured();
    const vault = this.state?.vault?.document;
    return {
      configured,
      unlocked: this.isUnlocked(),
      vault: vault
        ? {
            vaultId: vault.vaultId,
            destination: vault.destination,
            createdAt: vault.createdAt,
            ...(vault.clientId ? { clientId: vault.clientId } : {}),
          }
        : null,
      account: { ...this.state.account },
      folderName: this.rootName,
      device: this.state.devices[this.state.localDeviceId] ?? null,
      items: this.getItems(),
      conflicts: this.getConflicts(),
      linkableSyncItems: this.getLinkableSyncItems(),
      restore: [],
      activity: this.getActivity(),
      settings: this.getSettings(),
      pausedGlobal: this.state.pausedGlobal,
      queueCount: this.state.uploadQueue.length,
      processingFiles: this.getProcessingFiles(),
      issues: { ...this.state.issues },
      rootStatus: this.rootStatus,
      lastBackupAt: this.state.lastBackupAt,
      lastPollAt: this.state.lastPollAt,
      sourceUrl: SOURCE_URL,
      version: '1.0.0',
      platform: `${process.platform}-${process.arch}`,
      vaultKeyPresent: this.isUnlocked(),
    };
  }

  appInfo(): { name: string; license: string; sourceUrl: string; tagline: string } {
    return {
      name: APP_NAME,
      license: LICENSE_NAME,
      sourceUrl: SOURCE_URL,
      tagline: 'Your files, quietly kept.',
    };
  }

  async getRestoreBrowse(): Promise<RestoreBrowseEntry[]> {
    return this.browseBackup();
  }

  // Keep TypeScript aware that these methods exist for UI/IPC even when not
  // every path touches them in unit tests.
  describeCapabilities(): string[] {
    return [this.storage.kind, ...Object.entries(this.storage.capabilities).filter(([, value]) => value).map(([key]) => key)];
  }
}

function shuttingDownOrTemp(shuttingDown: boolean, relativePath: string): boolean {
  if (shuttingDown) return true;
  const base = path.basename(relativePath);
  return INTERNAL_TEMP_PREFIXES.some((prefix) => base.startsWith(prefix));
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

function availableCopyPath(destination: string): string {
  const dir = path.dirname(destination);
  const ext = path.extname(destination);
  const base = path.basename(destination, ext);
  let index = 1;
  let candidate = path.join(dir, `${base} (restored copy ${index})${ext}`);
  while (existsSync(candidate)) {
    index += 1;
    candidate = path.join(dir, `${base} (restored copy ${index})${ext}`);
  }
  return candidate;
}

// Referenced types kept exported for consumers of the engine snapshot.
export type {
  ActivityEvent,
  ConflictDetail,
  ConflictSummary,
  EngineSnapshot,
  ItemDetailView,
  RestoreBrowseEntry,
  RestoreSummary,
  Settings,
};
