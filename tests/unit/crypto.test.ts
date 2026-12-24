import { describe, expect, it } from 'vitest';
import {
  decodeHex,
  decryptRaw,
  deriveObjectKey,
  derivePasswordKey,
  encryptRaw,
  encodeHex,
  hashContent,
  ready,
  sodium,
  validatePassphrase,
} from '../../packages/engine/src/crypto';
import {
  DEFAULT_KDF_PARAMS,
  VaultError,
  changeVaultPassword,
  createVault,
  formatRecoveryKey,
  generateRecoveryKey,
  normalizeRecoveryKey,
  recoveryKeySuffix,
  unlockVaultWithPassword,
  unlockVaultWithRecoveryKey,
  verifyRecoveryKeySuffix,
} from '../../packages/engine/src/vault';

const FAST_KDF = { opsLimit: 1, memLimitBytes: 16 * 1024 * 1024 };

// Published test vector: draft-irtf-cfrg-xchacha-03, Appendix A.3.1.
const VECTOR = {
  plaintext:
    '4c616469657320616e642047656e746c656d656e206f662074686520636c617373206f66202739393a204966204920636f756c64206f6666657220796f75206f6e6c79206f6e652074697020666f7220746865206675747572652c2073756e73637265656e20776f756c642062652069742e',
  aad: '50515253c0c1c2c3c4c5c6c7',
  key: '808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f',
  nonce: '404142434445464748494a4b4c4d4e4f5051525354555657',
  ciphertext:
    'bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b4522f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff921f9664c97637da9768812f615c68b13b52e',
  tag: 'c0875924c1c7987947deafd8780acf49',
};

describe('crypto primitives', () => {
  it('matches the published XChaCha20-Poly1305 test vector', async () => {
    await ready();
    const combined = encryptRaw(
      decodeHex(VECTOR.key),
      decodeHex(VECTOR.nonce),
      decodeHex(VECTOR.plaintext),
      decodeHex(VECTOR.aad),
    );
    expect(encodeHex(combined)).toBe(VECTOR.ciphertext + VECTOR.tag);
    const plaintext = decryptRaw(
      decodeHex(VECTOR.key),
      decodeHex(VECTOR.nonce),
      combined,
      decodeHex(VECTOR.aad),
    );
    expect(encodeHex(plaintext)).toBe(VECTOR.plaintext);
  });

  it('rejects altered ciphertext, wrong AAD, and swapped object keys', async () => {
    await ready();
    const vaultKey = sodium.randombytes_buf(32);
    const keyA = deriveObjectKey(vaultKey, 'obj_a');
    const keyB = deriveObjectKey(vaultKey, 'obj_b');
    const nonce = sodium.randombytes_buf(24);
    const aadA = new TextEncoder().encode('elfsync-object:v1:obj_a');
    const ciphertext = encryptRaw(keyA, nonce, new TextEncoder().encode('secret'), aadA);

    expect(keyA).not.toEqual(keyB);
    expect(() =>
      decryptRaw(keyB, nonce, ciphertext, aadA),
    ).toThrowError(/authentication|decrypt/i);

    const tampered = new Uint8Array(ciphertext);
    tampered[0] ^= 0xff;
    expect(() => decryptRaw(keyA, nonce, tampered, aadA)).toThrow();

    expect(() =>
      decryptRaw(keyA, nonce, ciphertext, new TextEncoder().encode('elfsync-object:v1:obj_b')),
    ).toThrow();
  });

  it('hashes content deterministically as SHA-256', async () => {
    const a = hashContent(new TextEncoder().encode('hello'));
    const b = hashContent(new TextEncoder().encode('hello'));
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(hashContent(new TextEncoder().encode('hello!')));
  });

  it('derives Argon2id password keys deterministically with stored parameters', async () => {
    const salt = new Uint8Array(16).fill(7);
    const key1 = derivePasswordKey('correct horse battery staple', salt, FAST_KDF);
    const key2 = derivePasswordKey('correct horse battery staple', salt, FAST_KDF);
    const other = derivePasswordKey('correct horse battery staplE', salt, FAST_KDF);
    expect(key1).toHaveLength(32);
    expect(key1).toEqual(key2);
    expect(key1).not.toEqual(other);
  });

  it('uses 256 MB and 3 passes for new vaults by default', () => {
    expect(DEFAULT_KDF_PARAMS.algorithm).toBe('argon2id13');
    expect(DEFAULT_KDF_PARAMS.memLimitBytes).toBe(256 * 1024 * 1024);
    expect(DEFAULT_KDF_PARAMS.opsLimit).toBe(3);
  });

  it('enforces the password length, capital, number and symbol rules', () => {
    expect(() => validatePassphrase('short')).toThrow(VaultError);
    expect(() => validatePassphrase('elevenchars')).toThrowError(/12/);
    expect(() => validatePassphrase('twelve chars')).toThrowError(/capital/i);
    expect(() => validatePassphrase('Twelve chars')).toThrowError(/number/i);
    expect(() => validatePassphrase('Twelve chars 1')).toThrowError(/symbol/i);
    expect(() => validatePassphrase('Twelve chars 1!')).not.toThrow();
  });
});

describe('vault format', () => {
  it('creates a locked vault and unlocks it with the password', async () => {
    const created = await createVault('A long enough passphrase 42!', {
      destination: 'fake-drive',
      kdf: FAST_KDF,
      now: new Date('2026-12-23T12:00:00Z'),
    });
    expect(created.document.format).toBe('elfsync-vault');
    expect(created.document.version).toBe(1);
    expect(created.document.kdf.memLimitBytes).toBe(FAST_KDF.memLimitBytes);
    expect(created.document.kdf.opsLimit).toBe(1);
    expect(created.document.kdf.salt).toBeTruthy();
    expect(created.document.passwordKey.ciphertext).toBeTruthy();
    expect(created.document.recoveryKey.ciphertext).toBeTruthy();
    expect(JSON.stringify(created.document)).not.toContain('A long enough passphrase 42!');

    const unlocked = await unlockVaultWithPassword(created.document, 'A long enough passphrase 42!');
    expect(unlocked).toEqual(created.vaultKey);
  });

  it('reports a wrong password without returning any key material', async () => {
    const created = await createVault('A long enough passphrase 42!', {
      destination: 'fake-drive',
      kdf: FAST_KDF,
    });
    await expect(
      unlockVaultWithPassword(created.document, 'The wrong passphrase 42!'),
    ).rejects.toMatchObject({ code: 'wrong_password' });
  });

  it('unlocks with the recovery key and checks the last six characters', async () => {
    const created = await createVault('A long enough passphrase 42!', {
      destination: 'fake-drive',
      kdf: FAST_KDF,
    });
    const normalized = normalizeRecoveryKey(created.recoveryKey);
    expect(normalized).toMatch(/^[0-9A-F]{64}$/);
    expect(formatRecoveryKey(normalized)).toMatch(/^(?:[0-9A-F]{4}-){15}[0-9A-F]{4}$/);
    expect(created.recoveryKey).not.toContain('A long enough passphrase 42!');

    const suffix = recoveryKeySuffix(created.recoveryKey);
    expect(suffix).toHaveLength(6);
    expect(verifyRecoveryKeySuffix(created.recoveryKey, suffix)).toBe(true);
    expect(verifyRecoveryKeySuffix(created.recoveryKey, suffix.toLowerCase())).toBe(true);
    expect(verifyRecoveryKeySuffix(created.recoveryKey, '000000')).toBe(false);

    const unlocked = await unlockVaultWithRecoveryKey(created.document, created.recoveryKey);
    expect(unlocked).toEqual(created.vaultKey);
  });

  it('rejects malformed or wrong recovery keys', async () => {
    const created = await createVault('A long enough passphrase 42!', {
      destination: 'fake-drive',
      kdf: FAST_KDF,
    });
    await expect(
      unlockVaultWithRecoveryKey(created.document, 'not-a-real-key'),
    ).rejects.toMatchObject({ code: 'invalid_recovery_key' });
    const other = generateRecoveryKey();
    await expect(
      unlockVaultWithRecoveryKey(created.document, other),
    ).rejects.toMatchObject({ code: 'invalid_recovery_key' });
  });

  it('changes the password without changing the vault key and invalidates the old password', async () => {
    const created = await createVault('A long enough passphrase 42!', {
      destination: 'fake-drive',
      kdf: FAST_KDF,
    });
    const next = await changeVaultPassword(created.document, created.vaultKey, 'Another good passphrase 42!', {
      kdf: FAST_KDF,
    });
    expect(next.vaultId).toBe(created.document.vaultId);
    expect(next.kdf.salt).not.toBe(created.document.kdf.salt);
    expect(await unlockVaultWithPassword(next, 'Another good passphrase 42!')).toEqual(created.vaultKey);
    await expect(
      unlockVaultWithPassword(next, 'A long enough passphrase 42!'),
    ).rejects.toMatchObject({ code: 'wrong_password' });
    expect(await unlockVaultWithRecoveryKey(next, created.recoveryKey)).toEqual(created.vaultKey);
  });
});
