import type { VaultDocument } from './vault';

export type ItemMode = 'backup' | 'sync';
export type ItemType = 'file' | 'folder';

export interface Settings {
  startWithWindows: boolean;
  keepRunningInTray: boolean;
  explorerContextMenu: boolean;
  rememberPassword: boolean;
  askPasswordOnStart: boolean;
  maxFileSizeBytes: number;
  /** Hard ceiling the UI may raise the per-file limit to (SPEC section 11). */
  maxFileSizeLimitBytes: number;
  versionsToKeep: number;
  keepDeletedDays: number;
  notifyAfterHours: number;
  syncPollSeconds: number;
  quietSeconds: number;
  versionGroupMinutes: number;
  massDamageWindowMinutes: number;
  massDamageMinFiles: number;
  massDamageRatio: number;
  reconcileMinutes: number;
  orphanCleanupDays: number;
  monthlyRestoreCheck: boolean;
}

export interface ItemRecord {
  id: string;
  type: ItemType;
  name: string;
  mode: ItemMode;
  ownerDeviceId: string;
  /** Folder path under the vault root, e.g. OFFICE-PC/C/Users/Name/Docs or Synced/Docs. */
  remoteBase: string;
  /** Original owner root directory (parent directory for a single-file item). */
  originalRoot: string;
  /** Local path chosen on each linked computer (file path for a file item). */
  localPaths: Record<string, string>;
  ignoreRules: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FileRecord {
  id: string;
  itemId: string;
  /** POSIX-style path relative to the item root; a single-file item uses its basename. */
  relativePath: string;
  createdAt: string;
  updatedAt: string;
}

export type VersionKind = 'normal' | 'merge' | 'resolution' | 'tombstone' | 'conflict-copy';

export interface VersionRecord {
  id: string;
  fileId: string;
  itemId: string;
  deviceId: string;
  parentVersionIds: string[];
  baseVersionId: string | null;
  contentHash: string;
  size: number;
  modifiedTime: string;
  createdAt: string;
  deleted: boolean;
  /** Random ElfSync object ID used in AEAD key derivation and AAD. */
  objectId: string | null;
  /** Opaque storage ID returned by the adapter. */
  storageId: string | null;
  /** Storage path at upload time; bound inside the encrypted payload. */
  objectPath: string | null;
  versionGroupId: string;
  windowStart: string;
  kind: VersionKind;
  mergeOf?: string[];
  fromVersionId?: string;
}

export interface DeviceRecord {
  id: string;
  name: string;
  createdAt: string;
  lastSeen: string;
  latestRecordNo: number;
}

export interface AccountInfo {
  signedIn: boolean;
  email?: string;
  name?: string;
}

export type RemoteOp =
  | { type: 'upsertItem'; item: ItemRecord }
  | { type: 'upsertFile'; file: FileRecord }
  | { type: 'upsertVersion'; version: VersionRecord }
  | { type: 'removeVersion'; versionId: string; at: string }
  | { type: 'removeFile'; fileId: string; at: string }
  | { type: 'removeItem'; itemId: string; at: string }
  | { type: 'upsertDevice'; device: DeviceRecord };

export type ActivityType =
  | 'upload'
  | 'delete'
  | 'restore'
  | 'error'
  | 'retry'
  | 'conflict'
  | 'merge'
  | 'info'
  | 'auth'
  | 'pause';

export type ActivityLevel = 'info' | 'success' | 'warn' | 'error';

export interface ActivityEvent {
  id: string;
  type: ActivityType;
  level: ActivityLevel;
  message: string;
  itemId?: string;
  relativePath?: string;
  at: string;
}

export type UploadJobKind = 'upsert-version' | 'record';
export type UploadStage = 'queued' | 'content-uploaded' | 'record-uploaded';

export interface UploadJob {
  id: string;
  kind: UploadJobKind;
  itemId: string;
  recordNo: number;
  jobCreatedAt: string;
  attempts: number;
  nextRetryAt: string | null;
  stage: UploadStage;
  /** For upsert-version jobs; storageId/objectPath are filled after content upload. */
  version?: VersionRecord;
  newFile?: FileRecord;
  blobFile?: string;
  ops?: RemoteOp[];
  recordStorageId?: string;
  recordObjectId?: string;
  recordPath?: string;
  prunedVersionIds?: string[];
  lastErrorKind?: string;
  lastError?: string;
}

export interface StorageLocation {
  storageId: string;
  path: string;
}

export interface KnownRecord {
  deviceId: string;
  recordNo: number;
  createdAt: string;
  storageId: string;
  path: string;
}

export interface ProfileState {
  format: 1;
  localDeviceId: string;
  deviceName: string;
  folderName?: string;
  settings: Settings;
  vault: {
    document: VaultDocument;
    remoteStorageId?: string;
    /** Never written to disk; kept only so setup callers/tests can fetch it. */
    recoveryKey?: string;
  } | null;
  account: AccountInfo;
  items: ItemRecord[];
  files: FileRecord[];
  versions: VersionRecord[];
  devices: Record<string, DeviceRecord>;
  removedItemIds: Record<string, string>;
  removedFileIds: Record<string, string>;
  removedVersionIds: Record<string, string>;
  knownRecords: Record<string, KnownRecord>;
  nextRecordNo: number;
  uploadQueue: UploadJob[];
  activity: ActivityEvent[];
  pausedGlobal: boolean;
  issues: {
    rootIssue: 'trashed' | 'missing' | null;
    authLost: boolean;
    destinationFull: boolean;
    diskFull: boolean;
  };
  storageLocations: Record<string, StorageLocation>;
  localHeadByFile: Record<string, string>;
  lastBackupAt: string | null;
  lastPollAt: string | null;
  lastReconcileAt: string | null;
  lastStaleNotifyAt: string | null;
  damageEvents: Record<string, Array<{ fileId: string; at: string }>>;
  suppressMassDamageUntil: string | null;
  itemErrors: Record<string, string>;
  itemPauseReasons: Record<string, string>;
  oversizedFiles: Record<string, string[]>;
  lastSnapshotRecordNo: number;
}

export type ItemStatus =
  | 'backed_up'
  | 'uploading'
  | 'waiting_for_connection'
  | 'paused'
  | 'conflict'
  | 'error';

export interface ItemView {
  id: string;
  type: ItemType;
  name: string;
  path: string;
  mode: ItemMode;
  status: ItemStatus;
  lastBackupAt: string | null;
  fileCount: number;
  paused: boolean;
  pauseReason?: string;
  error?: string;
  conflictCount: number;
  ignoreRules: string[];
  remoteBase: string;
  ownerDeviceId: string;
  active: boolean;
  createdAt: string;
}

export interface VersionView {
  id: string;
  createdAt: string;
  size: number;
  contentHash: string;
  deviceId: string;
  deviceName: string;
  deleted: boolean;
  isCurrent: boolean;
  kind: VersionKind;
  versionGroupId: string;
}

export interface ItemDetailView {
  item: ItemView;
  files: Array<{
    fileId: string;
    relativePath: string;
    deleted: boolean;
    deletedAt: string | null;
    currentVersionId: string | null;
    currentHash: string | null;
    size: number;
    modifiedTime: string | null;
    versions: VersionView[];
  }>;
}

export interface ConflictSummary {
  id: string;
  fileId: string;
  itemId: string;
  relativePath: string;
  kind: 'text' | 'delete-edit';
  oursVersionId: string;
  theirsVersionId: string;
  otherDeviceName: string;
  createdAt: string;
}

export interface ConflictSide {
  versionId: string;
  deviceId: string;
  deviceName: string;
  deleted: boolean;
  contentHash: string;
  size: number;
  createdAt: string;
  text: string | null;
  binary: boolean;
}

export interface ConflictDetail extends ConflictSummary {
  ours: ConflictSide;
  theirs: ConflictSide;
  base: ConflictSide | null;
  suggestedMerge: string | null;
  canAutoMerge: boolean;
}

export interface ConflictResolutionRequest {
  choice?: 'ours' | 'theirs' | 'merge' | 'delete';
  content?: string;
}

export interface LinkableSyncItem {
  itemId: string;
  name: string;
  remoteBase: string;
  fileCount: number;
  ownerDeviceName: string;
}

export interface LinkConflict {
  relativePath: string;
  localPath: string;
  localHash: string;
  remoteHash: string;
}

export interface LinkSyncPlan {
  itemId: string;
  localPath: string;
  activeFiles: number;
  conflicts: LinkConflict[];
}

export interface LinkSyncResult {
  needsDecision: boolean;
  conflicts: LinkConflict[];
  item: ItemView | null;
}

export interface RestoreBrowseEntry {
  fileId: string;
  itemId: string;
  itemName: string;
  mode: ItemMode;
  relativePath: string;
  originalRoot: string;
  originalPath: string;
  deleted: boolean;
  deletedAt: string | null;
  currentVersionId: string | null;
  contentHash: string | null;
  size: number;
  modifiedTime: string | null;
  versions: VersionView[];
}

export interface RestoreSelection {
  fileId: string;
  versionId?: string;
}

export type ConflictPolicy = 'ask' | 'replace' | 'keep_both' | 'skip';

export interface RestoreRequest {
  mode: 'download' | 'quick_selected' | 'quick_all';
  selections?: RestoreSelection[];
  targetDir?: string;
  rootMappings?: Record<string, string>;
  conflictPolicy?: ConflictPolicy;
  perFilePolicy?: Record<string, Exclude<ConflictPolicy, 'ask'>>;
}

export interface RestoreConflict {
  path: string;
  fileId: string;
  versionId: string;
}

export interface RestoreRestored {
  fileId: string;
  versionId: string;
  path: string;
  contentHash: string;
  reusedExisting: boolean;
}

export interface RestoreIssue {
  fileId?: string;
  versionId?: string;
  path: string;
  reason: string;
  previousVersionId?: string;
}

export interface RestoreSummary {
  restored: RestoreRestored[];
  skipped: RestoreIssue[];
  failed: RestoreIssue[];
  needsDecision: RestoreConflict[];
}

export interface NotifyEvent {
  kind:
    | 'conflict'
    | 'auth_lost'
    | 'stale_backup'
    | 'destination_full'
    | 'disk_full'
    | 'root_issue'
    | 'mass_change'
    | 'locked_file'
    | 'restore_check'
    | 'context_menu';
  title: string;
  body: string;
}

export type ProcessingStage = 'queued' | 'uploaded' | 'saving';

export interface ProcessingFileView {
  itemId: string;
  itemName: string;
  relativePath: string;
  progress: number;
  stage: ProcessingStage;
  waiting: boolean;
  deleting: boolean;
}

export interface EngineSnapshot {
  configured: boolean;
  unlocked: boolean;
  vault: {
    vaultId: string;
    destination: string;
    createdAt: string;
    clientId?: string;
  } | null;
  account: AccountInfo;
  folderName: string;
  device: DeviceRecord | null;
  items: ItemView[];
  conflicts: ConflictSummary[];
  linkableSyncItems: LinkableSyncItem[];
  restore: RestoreBrowseEntry[];
  activity: ActivityEvent[];
  settings: Settings;
  pausedGlobal: boolean;
  queueCount: number;
  processingFiles: ProcessingFileView[];
  issues: ProfileState['issues'];
  rootStatus: 'ok' | 'trashed' | 'missing' | 'unknown';
  lastBackupAt: string | null;
  lastPollAt: string | null;
  sourceUrl: string;
  version: string;
  platform: string;
  vaultKeyPresent: boolean;
}
