import {
  decodeBase64,
  deriveObjectKey,
  encodeBase64,
  encryptRaw,
  decryptRaw,
  fromUtf8,
  hashContent,
  objectAad,
  randomBytes,
  utf8,
} from './crypto';
import type { DeviceRecord, FileRecord, ItemRecord, RemoteOp, VersionRecord } from './types';

export type ObjectIntegrityCode =
  | 'malformed'
  | 'unsupported_version'
  | 'authentication_failed'
  | 'object_id_mismatch'
  | 'path_mismatch'
  | 'hash_mismatch'
  | 'wrong_payload_type';

export class ObjectIntegrityError extends Error {
  readonly code: ObjectIntegrityCode;

  constructor(code: ObjectIntegrityCode, message: string) {
    super(message);
    this.name = 'ObjectIntegrityError';
    this.code = code;
  }
}

export interface EncryptedEnvelope {
  format: 'elfsync-object';
  version: 1;
  algorithm: 'xchacha20poly1305-ietf';
  objectId: string;
  nonce: string;
  ciphertext: string;
}

export interface FilePayload {
  format: 'elfsync-file';
  version: 1;
  objectId: string;
  path: string;
  contentHash: string;
  size: number;
  modifiedTime: string;
  data: string;
}

export interface RecordPayload {
  format: 'elfsync-record';
  version: 1;
  objectId: string;
  path: string;
  deviceId: string;
  recordNo: number;
  createdAt: string;
  ops: RemoteOp[];
}

export interface SnapshotPayload {
  format: 'elfsync-snapshot';
  version: 1;
  objectId: string;
  path: string;
  deviceId: string;
  recordNo: number;
  createdAt: string;
  items: ItemRecord[];
  files: FileRecord[];
  versions: VersionRecord[];
  devices: Record<string, DeviceRecord>;
  removedItemIds: Record<string, string>;
  removedFileIds: Record<string, string>;
  removedVersionIds: Record<string, string>;
}

type PayloadWithIdentity = { format: string; version: number; objectId: string; path: string };

function serializePayload(payload: unknown): Uint8Array {
  return utf8(JSON.stringify(payload));
}

function encryptPayload(
  vaultKey: Uint8Array,
  objectId: string,
  payload: object,
  nonce?: Uint8Array,
): Uint8Array {
  const actualNonce = nonce ?? randomBytes(24);
  const key = deriveObjectKey(vaultKey, objectId);
  const ciphertext = encryptRaw(key, actualNonce, serializePayload(payload), objectAad(objectId));
  const envelope: EncryptedEnvelope = {
    format: 'elfsync-object',
    version: 1,
    algorithm: 'xchacha20poly1305-ietf',
    objectId,
    nonce: encodeBase64(actualNonce),
    ciphertext: encodeBase64(ciphertext),
  };
  return utf8(JSON.stringify(envelope));
}

export function parseEnvelope(bytes: Uint8Array): EncryptedEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(bytes));
  } catch {
    throw new ObjectIntegrityError('malformed', 'Encrypted object is not valid JSON');
  }
  const envelope = parsed as Partial<EncryptedEnvelope>;
  if (
    !envelope ||
    envelope.format !== 'elfsync-object' ||
    typeof envelope.objectId !== 'string' ||
    typeof envelope.nonce !== 'string' ||
    typeof envelope.ciphertext !== 'string'
  ) {
    throw new ObjectIntegrityError('malformed', 'Encrypted object envelope is missing fields');
  }
  if (envelope.version !== 1) {
    throw new ObjectIntegrityError('unsupported_version', 'Encrypted object format is newer');
  }
  if (envelope.algorithm !== 'xchacha20poly1305-ietf') {
    throw new ObjectIntegrityError('unsupported_version', 'Unsupported encryption algorithm');
  }
  return envelope as EncryptedEnvelope;
}

function decryptPayload<T extends PayloadWithIdentity>(
  vaultKey: Uint8Array,
  bytes: Uint8Array,
  expected: { objectId?: string; path?: string; format?: string },
  nonceOverride?: Uint8Array,
): { payload: T; envelope: EncryptedEnvelope } {
  const envelope = parseEnvelope(bytes);
  if (expected.objectId && envelope.objectId !== expected.objectId) {
    throw new ObjectIntegrityError(
      'object_id_mismatch',
      'Encrypted object ID does not match the version being restored',
    );
  }
  const key = deriveObjectKey(vaultKey, envelope.objectId);
  let plaintext: Uint8Array;
  try {
    plaintext = decryptRaw(
      key,
      nonceOverride ?? decodeBase64(envelope.nonce),
      decodeBase64(envelope.ciphertext),
      objectAad(envelope.objectId),
    );
  } catch {
    throw new ObjectIntegrityError(
      'authentication_failed',
      'Encrypted object was altered or cannot be authenticated',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(plaintext));
  } catch {
    throw new ObjectIntegrityError('malformed', 'Decrypted payload is not valid JSON');
  }
  const payload = parsed as T;
  if (!payload || payload.format !== expected.format || payload.objectId !== envelope.objectId) {
    if (payload && payload.format !== expected.format) {
      throw new ObjectIntegrityError('wrong_payload_type', 'Encrypted object has the wrong type');
    }
    throw new ObjectIntegrityError('object_id_mismatch', 'Encrypted payload identity does not match');
  }
  if (payload.version !== 1) {
    throw new ObjectIntegrityError('unsupported_version', 'Encrypted payload version is newer');
  }
  if (payload.objectId !== envelope.objectId) {
    throw new ObjectIntegrityError('object_id_mismatch', 'Encrypted payload Object ID mismatch');
  }
  if (expected.path !== undefined && payload.path !== expected.path) {
    throw new ObjectIntegrityError(
      'path_mismatch',
      'The original path inside the object does not match the expected Drive name',
    );
  }
  return { payload, envelope };
}

export interface EncryptFileObjectInput {
  objectId: string;
  path: string;
  content: Uint8Array;
  modifiedTime: string;
  nonce?: Uint8Array;
}

export function encryptFileObject(vaultKey: Uint8Array, input: EncryptFileObjectInput): Uint8Array {
  const payload: FilePayload = {
    format: 'elfsync-file',
    version: 1,
    objectId: input.objectId,
    path: input.path,
    contentHash: hashContent(input.content),
    size: input.content.length,
    modifiedTime: input.modifiedTime,
    data: encodeBase64(input.content),
  };
  return encryptPayload(vaultKey, input.objectId, payload, input.nonce);
}

export interface DecryptFileResult {
  payload: FilePayload;
  content: Uint8Array;
  envelope: EncryptedEnvelope;
}

export function decryptFileObject(
  vaultKey: Uint8Array,
  bytes: Uint8Array,
  expected: { objectId?: string; path?: string } = {},
): DecryptFileResult {
  const { payload, envelope } = decryptPayload<FilePayload>(vaultKey, bytes, {
    objectId: expected.objectId,
    path: expected.path,
    format: 'elfsync-file',
  });
  const content = decodeBase64(payload.data);
  if (content.length !== payload.size || hashContent(content) !== payload.contentHash) {
    throw new ObjectIntegrityError('hash_mismatch', 'Decrypted file content failed its hash check');
  }
  return { payload, content, envelope };
}

export interface EncryptRecordInput {
  objectId: string;
  path: string;
  deviceId: string;
  recordNo: number;
  createdAt: string;
  ops: RemoteOp[];
  nonce?: Uint8Array;
}

export function encryptRecordObject(vaultKey: Uint8Array, input: EncryptRecordInput): Uint8Array {
  const payload: RecordPayload = {
    format: 'elfsync-record',
    version: 1,
    objectId: input.objectId,
    path: input.path,
    deviceId: input.deviceId,
    recordNo: input.recordNo,
    createdAt: input.createdAt,
    ops: input.ops,
  };
  return encryptPayload(vaultKey, input.objectId, payload, input.nonce);
}

export function decryptRecordObject(
  vaultKey: Uint8Array,
  bytes: Uint8Array,
  expected: { objectId?: string; path?: string } = {},
): { payload: RecordPayload; pathMatches: boolean } {
  const { payload } = decryptPayload<RecordPayload>(vaultKey, bytes, {
    objectId: expected.objectId,
    format: 'elfsync-record',
  });
  const pathMatches = expected.path === undefined || payload.path === expected.path;
  if (expected.path !== undefined && !pathMatches) {
    throw new ObjectIntegrityError('path_mismatch', 'Record path inside the object does not match Drive');
  }
  return { payload, pathMatches };
}

export interface EncryptSnapshotInput {
  objectId: string;
  path: string;
  deviceId: string;
  recordNo: number;
  createdAt: string;
  items: ItemRecord[];
  files: FileRecord[];
  versions: VersionRecord[];
  devices: Record<string, DeviceRecord>;
  removedItemIds: Record<string, string>;
  removedFileIds: Record<string, string>;
  removedVersionIds: Record<string, string>;
  nonce?: Uint8Array;
}

export function encryptSnapshotObject(vaultKey: Uint8Array, input: EncryptSnapshotInput): Uint8Array {
  const payload: SnapshotPayload = {
    format: 'elfsync-snapshot',
    version: 1,
    objectId: input.objectId,
    path: input.path,
    deviceId: input.deviceId,
    recordNo: input.recordNo,
    createdAt: input.createdAt,
    items: input.items,
    files: input.files,
    versions: input.versions,
    devices: input.devices,
    removedItemIds: input.removedItemIds,
    removedFileIds: input.removedFileIds,
    removedVersionIds: input.removedVersionIds,
  };
  return encryptPayload(vaultKey, input.objectId, payload, input.nonce);
}

export function decryptSnapshotObject(
  vaultKey: Uint8Array,
  bytes: Uint8Array,
  expected: { objectId?: string; path?: string } = {},
): SnapshotPayload {
  return decryptPayload<SnapshotPayload>(vaultKey, bytes, {
    objectId: expected.objectId,
    path: expected.path,
    format: 'elfsync-snapshot',
  }).payload;
}
