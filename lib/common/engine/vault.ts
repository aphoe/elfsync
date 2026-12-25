import {
  decodeBase64,
  decodeHex,
  deriveObjectKey,
  derivePasswordKey,
  encodeBase64,
  encodeHex,
  encryptRaw,
  decryptRaw,
  fromUtf8,
  generateKey,
  randomBytes,
  randomId,
  ready,
  utf8,
  validatePassphrase,
} from './crypto';
import { VaultError, type VaultErrorCode } from './errors';

export { VaultError, type VaultErrorCode };

export interface VaultKdf {
  algorithm: 'argon2id13';
  opsLimit: number;
  memLimitBytes: number;
  saltBytes: number;
  salt: string;
}

export interface SealedKey {
  nonce: string;
  ciphertext: string;
}

export type VaultDestination = 'google-drive' | 'fake-drive';

export interface VaultDocument {
  format: 'elfsync-vault';
  version: 1;
  vaultId: string;
  createdAt: string;
  destination: VaultDestination;
  clientId?: string;
  kdf: VaultKdf;
  passwordKey: SealedKey;
  recoveryKey: SealedKey;
  /** Sealed vaultId used to check a remembered vault key without the password. */
  keyVerifier?: SealedKey;
}

export interface VaultCreation {
  document: VaultDocument;
  vaultKey: Uint8Array;
  recoveryKey: string;
}

export interface CreateVaultOptions {
  destination?: VaultDestination;
  clientId?: string;
  now?: Date;
  kdf?: {
    opsLimit?: number;
    memLimitBytes?: number;
  };
}

export const DEFAULT_KDF_PARAMS = Object.freeze({
  algorithm: 'argon2id13' as const,
  opsLimit: 3,
  memLimitBytes: 256 * 1024 * 1024,
  saltBytes: 16,
});

function assertPassword(password: string): void {
  validatePassphrase(password);
}

function passwordAad(vaultId: string): Uint8Array {
  return utf8(`elfsync-vault-key:v1:${vaultId}:password`);
}

function recoveryAad(vaultId: string): Uint8Array {
  return utf8(`elfsync-vault-key:v1:${vaultId}:recovery`);
}

function sealBytes(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): SealedKey {
  const nonce = randomBytes(24);
  return {
    nonce: encodeBase64(nonce),
    ciphertext: encodeBase64(encryptRaw(key, nonce, plaintext, aad)),
  };
}

function sealKey(key: Uint8Array, vaultKey: Uint8Array, aad: Uint8Array): SealedKey {
  return sealBytes(key, vaultKey, aad);
}

function keyVerifierAad(vaultId: string): Uint8Array {
  return utf8(`elfsync-vault-key-check:v1:${vaultId}`);
}

function createKeyVerifier(vaultKey: Uint8Array, vaultId: string): SealedKey {
  return sealBytes(
    deriveObjectKey(vaultKey, 'vault-key-verifier'),
    utf8(vaultId),
    keyVerifierAad(vaultId),
  );
}

/** Verify a remembered raw vault key against the vault document's sealed check. */
export function verifyVaultKey(doc: VaultDocument, vaultKey: Uint8Array): boolean {
  if (vaultKey.length !== 32) return false;
  if (!doc.keyVerifier) return true;
  try {
    const plaintext = decryptRaw(
      deriveObjectKey(vaultKey, 'vault-key-verifier'),
      decodeBase64(doc.keyVerifier.nonce),
      decodeBase64(doc.keyVerifier.ciphertext),
      keyVerifierAad(doc.vaultId),
    );
    return fromUtf8(plaintext) === doc.vaultId;
  } catch {
    return false;
  }
}

async function deriveFromDocument(doc: VaultDocument, password: string): Promise<Uint8Array> {
  await ready();
  const salt = decodeBase64(doc.kdf.salt);
  if (salt.length !== doc.kdf.saltBytes) {
    throw new VaultError('invalid_vault', 'Vault salt length is invalid');
  }
  return derivePasswordKey(password, salt, {
    opsLimit: doc.kdf.opsLimit,
    memLimitBytes: doc.kdf.memLimitBytes,
  });
}

export async function createVault(
  password: string,
  options: CreateVaultOptions = {},
): Promise<VaultCreation> {
  assertPassword(password);
  await ready();

  const kdf = {
    ...DEFAULT_KDF_PARAMS,
    ...(options.kdf?.opsLimit !== undefined ? { opsLimit: options.kdf.opsLimit } : {}),
    ...(options.kdf?.memLimitBytes !== undefined
      ? { memLimitBytes: options.kdf.memLimitBytes }
      : {}),
  };
  const salt = randomBytes(kdf.saltBytes);
  const passwordKey = derivePasswordKey(password, salt, kdf);
  const vaultKey = generateKey();
  const recoveryBytes = generateKey();
  const recoveryKey = formatRecoveryKey(encodeHex(recoveryBytes));
  const vaultId = randomId('vault', 12);

  const document: VaultDocument = {
    format: 'elfsync-vault',
    version: 1,
    vaultId,
    createdAt: (options.now ?? new Date()).toISOString(),
    destination: options.destination ?? 'google-drive',
    ...(options.clientId ? { clientId: options.clientId } : {}),
    kdf: {
      algorithm: 'argon2id13',
      opsLimit: kdf.opsLimit,
      memLimitBytes: kdf.memLimitBytes,
      saltBytes: kdf.saltBytes,
      salt: encodeBase64(salt),
    },
    passwordKey: sealKey(passwordKey, vaultKey, passwordAad(vaultId)),
    recoveryKey: sealKey(recoveryBytes, vaultKey, recoveryAad(vaultId)),
    keyVerifier: createKeyVerifier(vaultKey, vaultId),
  };

  return { document, vaultKey, recoveryKey };
}

export async function unlockVaultWithPassword(
  doc: VaultDocument,
  password: string,
): Promise<Uint8Array> {
  if (doc.format !== 'elfsync-vault' || doc.version !== 1) {
    throw new VaultError('unsupported_version', 'This vault format is newer than this app');
  }
  const passwordKey = await deriveFromDocument(doc, password);
  try {
    return decryptRaw(
      passwordKey,
      decodeBase64(doc.passwordKey.nonce),
      decodeBase64(doc.passwordKey.ciphertext),
      passwordAad(doc.vaultId),
    );
  } catch {
    throw new VaultError('wrong_password', 'That password does not unlock this vault');
  }
}

export async function unlockVaultWithRecoveryKey(
  doc: VaultDocument,
  recoveryKey: string,
): Promise<Uint8Array> {
  if (doc.format !== 'elfsync-vault' || doc.version !== 1) {
    throw new VaultError('unsupported_version', 'This vault format is newer than this app');
  }
  await ready();
  const normalized = normalizeRecoveryKey(recoveryKey);
  const recoveryBytes = decodeHex(normalized);
  try {
    return decryptRaw(
      recoveryBytes,
      decodeBase64(doc.recoveryKey.nonce),
      decodeBase64(doc.recoveryKey.ciphertext),
      recoveryAad(doc.vaultId),
    );
  } catch {
    throw new VaultError('invalid_recovery_key', 'That recovery key does not unlock this vault');
  }
}

export async function changeVaultPassword(
  doc: VaultDocument,
  vaultKey: Uint8Array,
  newPassword: string,
  options: { kdf?: CreateVaultOptions['kdf']; clientId?: string } = {},
): Promise<VaultDocument> {
  assertPassword(newPassword);
  await ready();
  const salt = randomBytes(doc.kdf.saltBytes);
  const opsLimit = options.kdf?.opsLimit ?? doc.kdf.opsLimit;
  const memLimitBytes = options.kdf?.memLimitBytes ?? doc.kdf.memLimitBytes;
  const passwordKey = derivePasswordKey(newPassword, salt, { opsLimit, memLimitBytes });
  return {
    ...doc,
    ...(options.clientId ? { clientId: options.clientId } : {}),
    kdf: {
      algorithm: 'argon2id13',
      opsLimit,
      memLimitBytes,
      saltBytes: doc.kdf.saltBytes,
      salt: encodeBase64(salt),
    },
    passwordKey: sealKey(passwordKey, vaultKey, passwordAad(doc.vaultId)),
  };
}

/** Replace the sealed key for a newly generated vault key (rare key-replacement flow). */
export async function rewrapVaultWithNewKey(
  doc: VaultDocument,
  newVaultKey: Uint8Array,
  password: string,
  options: { kdf?: CreateVaultOptions['kdf'] } = {},
): Promise<{ document: VaultDocument; recoveryKey: string }> {
  assertPassword(password);
  await ready();
  const salt = randomBytes(doc.kdf.saltBytes);
  const opsLimit = options.kdf?.opsLimit ?? doc.kdf.opsLimit;
  const memLimitBytes = options.kdf?.memLimitBytes ?? doc.kdf.memLimitBytes;
  const passwordKey = derivePasswordKey(password, salt, { opsLimit, memLimitBytes });
  const recoveryBytes = generateKey();
  const recoveryKey = formatRecoveryKey(encodeHex(recoveryBytes));
  const document: VaultDocument = {
    ...doc,
    kdf: {
      algorithm: 'argon2id13',
      opsLimit,
      memLimitBytes,
      saltBytes: doc.kdf.saltBytes,
      salt: encodeBase64(salt),
    },
    passwordKey: sealKey(passwordKey, newVaultKey, passwordAad(doc.vaultId)),
    recoveryKey: sealKey(recoveryBytes, newVaultKey, recoveryAad(doc.vaultId)),
    keyVerifier: createKeyVerifier(newVaultKey, doc.vaultId),
  };
  return { document, recoveryKey };
}

export function generateRecoveryKey(): string {
  return formatRecoveryKey(encodeHex(generateKey()));
}

/** Strip formatting and validate a recovery key; returns 64 uppercase hex digits. */
export function normalizeRecoveryKey(input: string): string {
  const normalized = String(input ?? '')
    .toUpperCase()
    .replace(/[^0-9A-F]/g, '');
  if (normalized.length !== 64) {
    throw new VaultError('invalid_recovery_key', 'A recovery key has 64 letters and numbers');
  }
  return normalized;
}

export function formatRecoveryKey(normalizedHex: string): string {
  const clean = normalizedHex.toUpperCase().replace(/[^0-9A-F]/g, '');
  const groups = clean.match(/.{1,4}/g) ?? [];
  return groups.join('-');
}

export function recoveryKeySuffix(recoveryKey: string): string {
  return normalizeRecoveryKey(recoveryKey).slice(-6);
}

export function verifyRecoveryKeySuffix(recoveryKey: string, typedSuffix: string): boolean {
  try {
    const cleanTyped = String(typedSuffix ?? '')
      .toUpperCase()
      .replace(/[^0-9A-F]/g, '');
    return cleanTyped.length === 6 && cleanTyped === recoveryKeySuffix(recoveryKey);
  } catch {
    return false;
  }
}

export function vaultDocumentToJson(doc: VaultDocument): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function parseVaultDocument(text: string): VaultDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new VaultError('invalid_vault', 'vault.json is not valid JSON');
  }
  const doc = parsed as Partial<VaultDocument>;
  if (
    !doc ||
    doc.format !== 'elfsync-vault' ||
    doc.version !== 1 ||
    !doc.vaultId ||
    !doc.kdf ||
    !doc.passwordKey ||
    !doc.recoveryKey
  ) {
    throw new VaultError('invalid_vault', 'vault.json is missing required fields');
  }
  return doc as VaultDocument;
}
