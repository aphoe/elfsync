import { createHash } from 'node:crypto';
import sodium from 'libsodium-wrappers-sumo';
import { isPasswordStrong, passwordRuleSummary } from './password-rules';
import { VaultError } from './errors';

export { sodium };

export class CryptoError extends Error {
  readonly code: 'authentication_failed' | 'invalid_input';

  constructor(code: CryptoError['code'], message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}

let readyPromise: Promise<void> | null = null;

/** Resolve libsodium's WebAssembly initialisation exactly once. */
export function ready(): Promise<void> {
  if (!readyPromise) {
    readyPromise = Promise.resolve(sodium.ready).then(() => undefined);
  }
  return readyPromise;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

export function fromUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

export function encodeHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function decodeHex(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
    throw new CryptoError('invalid_input', 'Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

export function decodeBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64'));
}

export function randomBytes(length: number): Uint8Array {
  return sodium.randombytes_buf(length);
}

export function randomId(prefix: string, bytes = 12): string {
  return `${prefix}_${encodeHex(randomBytes(bytes))}`;
}

export function generateKey(): Uint8Array {
  return randomBytes(32);
}

/** SHA-256 content hash, lowercase hex. */
export function hashContent(content: Uint8Array): string {
  // libsodium's generichash is BLAKE2b, so use Node's crypto SHA-256 for the
  // content identifier required by the spec. This is a plain hash, not crypto
  // we designed ourselves.
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Per-object key derived from the 256-bit vault key and the object's unique
 * ElfSync ID. libsodium's keyed BLAKE2b is a PRF; the object ID is not secret.
 */
export function deriveObjectKey(vaultKey: Uint8Array, objectId: string): Uint8Array {
  if (vaultKey.length !== 32) {
    throw new CryptoError('invalid_input', 'Vault key must be 32 bytes');
  }
  return sodium.crypto_generichash(
    32,
    utf8(`elfsync-object-key-v1:${objectId}`),
    vaultKey,
  );
}

export function objectAad(objectId: string): Uint8Array {
  return utf8(`elfsync-object:v1:${objectId}`);
}

/** Encrypt as XChaCha20-Poly1305 IETF. Returns ciphertext + 16-byte tag. */
export function encryptRaw(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  if (key.length !== 32) throw new CryptoError('invalid_input', 'Key must be 32 bytes');
  if (nonce.length !== 24) throw new CryptoError('invalid_input', 'Nonce must be 24 bytes');
  return sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, aad, null, nonce, key);
}

export function decryptRaw(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
): Uint8Array {
  if (key.length !== 32) throw new CryptoError('invalid_input', 'Key must be 32 bytes');
  if (nonce.length !== 24) throw new CryptoError('invalid_input', 'Nonce must be 24 bytes');
  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, ciphertext, aad, nonce, key);
  } catch {
    throw new CryptoError('authentication_failed', 'Object could not be authenticated or decrypted');
  }
}

export function validatePassphrase(password: string): void {
  if (typeof password !== 'string' || !isPasswordStrong(password)) {
    throw new VaultError('weak_password', passwordRuleSummary());
  }
}

export interface Argon2Overrides {
  opsLimit?: number;
  memLimitBytes?: number;
}

/**
 * Derive a 256-bit password key with Argon2id13. Callers must await ready()
 * once before invoking this synchronous libsodium function.
 */
export function derivePasswordKey(
  password: string,
  salt: Uint8Array,
  overrides: Argon2Overrides = {},
): Uint8Array {
  const opsLimit = overrides.opsLimit ?? 3;
  const memLimitBytes = overrides.memLimitBytes ?? 256 * 1024 * 1024;
  if (salt.length !== 16) {
    throw new CryptoError('invalid_input', 'Argon2id salt must be 16 bytes');
  }
  if (!Number.isInteger(opsLimit) || opsLimit < 1) {
    throw new CryptoError('invalid_input', 'Argon2id opsLimit must be a positive integer');
  }
  if (!Number.isInteger(memLimitBytes) || memLimitBytes < 8 * 1024 * 1024) {
    throw new CryptoError('invalid_input', 'Argon2id memLimit must be at least 8 MiB');
  }
  return sodium.crypto_pwhash(
    32,
    password,
    salt,
    opsLimit,
    memLimitBytes,
    sodium.crypto_pwhash_ALG_ARGON2ID13,
  );
}
