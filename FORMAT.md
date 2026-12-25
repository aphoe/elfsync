# ElfSync backup format — version 1

This document describes the on-disk and Google Drive format written by ElfSync
1.0.0. It is public so that files can be recovered even if the ElfSync project
is abandoned. The same implementation in `lib/common/engine` is used by the
desktop app, the fake test destination and the separate offline decryption
tool.

## Design rules

- **File contents and change records are encrypted on the user's computer.**
  Google Drive and anyone with access to the Drive folder see file and folder
  names, approximate sizes and change times. They cannot read file contents or
  change records.
- **No custom cryptography.** Primitives come from libsodium
  (`libsodium-wrappers-sumo`) and Node's built-in SHA-256:
  - XChaCha20-Poly1305 IETF AEAD (24-byte nonce, 16-byte Poly1305 tag);
  - Argon2id13 password hashing (default 256 MiB memory, 3 passes, 16-byte salt);
  - keyed BLAKE2b-256 (`crypto_generichash`) for per-object key derivation;
  - SHA-256 for content hashes.
- **Every encrypted object is bound to its own identity.** The AEAD associated
  data and the derived content key both include the object's random/logical
  Object ID and format version. A swapped object, an altered byte, or an object
  from another vault fails authentication.
- **The original path is inside the encrypted part as well.** A file payload
  contains the storage path it was created for. If it does not match the path
  expected from the version record, decryption refuses it.
- **Unknown newer formats are refused.** If a vault, object payload or snapshot
  has a version other than 1, the app stops reading and writing that data and
  asks for an update.

## Drive folder layout

The app creates one root folder named by the user (default `ElfSync`) in the
user's My Drive using only the `https://www.googleapis.com/auth/drive.file`
scope. Everything below it uses POSIX-style paths:

```text
ElfSync/
  README.txt                               plain-text recovery instructions
  vault.json                               format version, salt, locked keys
  files/
    OFFICE-PC/C/Users/Name/Documents/notes.txt.enc
    Synced/<item name>/config.txt.enc
  history/
    OFFICE-PC/C/Users/Name/Documents/notes.txt.2026-12-23_1304.enc
  deleted/
    OFFICE-PC/C/Users/Name/Documents/old.txt.enc
  records/
    <device-id>/000001.json.enc            encrypted change records
  snapshots/
    <device-id>/000001.json.enc            encrypted full index
```

- File and folder names stay readable at the destination. `.enc` is appended to
  encrypted file names. Drive's own filenames may be renamed without breaking
  restore because the engine tracks objects by storage ID; the encrypted
  payload still contains the original storage path and a path mismatch is
  rejected.
- An encrypted content object is never edited after upload. A new version is a
  new Drive file. Once its record is saved, the previous current object is moved
  from `files/` to `history/` (or to `deleted/` when the file was deleted).
- Each computer writes only its own `records/<device-id>/` and
  `snapshots/<device-id>/` files. Record paths are deterministic from the
  device ID and monotonically increasing record number, which makes retries
  idempotent.
- `vault.json` is **replaced, not updated**: a new `vault.json` is uploaded and
  then every old `vault.json` object is permanently deleted, so Drive does not
  keep the old locked vault key as a revision of the new file.
- Unused objects left by an interrupted upload are not referenced by any
  record. They are never required for restore and are safe to remove after 7
  days.

## Base64 and text encodings

- `base64` means standard RFC 4648 base64 with padding.
- `objectId` strings are ASCII. Content object IDs are `obj_` + 24 lowercase hex
  characters. Record and snapshot object IDs are deterministic:
  `rec_<deviceId>_<recordNo>` and `snap_<deviceId>_<recordNo>`.
- Dates are ISO 8601 UTC strings, e.g. `2026-12-23T13:04:05.000Z`.
- `SHA-256` hashes are lowercase hex encoded.

## `vault.json`

```json
{
  "format": "elfsync-vault",
  "version": 1,
  "vaultId": "vault_0123456789abcdef01234567",
  "createdAt": "2026-12-23T12:00:00.000Z",
  "destination": "google-drive",
  "clientId": "optional OAuth client id used to create it",
  "kdf": {
    "algorithm": "argon2id13",
    "opsLimit": 3,
    "memLimitBytes": 268435456,
    "saltBytes": 16,
    "salt": "<base64 16 bytes>"
  },
  "passwordKey": { "nonce": "<base64 24 bytes>", "ciphertext": "<base64>" },
  "recoveryKey": { "nonce": "<base64 24 bytes>", "ciphertext": "<base64>" },
  "keyVerifier": { "nonce": "<base64 24 bytes>", "ciphertext": "<base64>" }
}
```

### Vault keys and sealed fields

- **Vault key**: 32 random bytes generated at setup. It is never written to
  Drive in the clear. All file content keys and the key verifier are derived
  from it.
- **Password key**: 32 bytes from Argon2id13 over the UTF-8 password, the 16-byte
  `kdf.salt`, `opsLimit` and `memLimitBytes`. `kdf` records the parameters so a
  future vault can use different work factors. Passwords must be at least 12
  characters.
- **Recovery key**: 32 random bytes, displayed as 64 uppercase hexadecimal
  characters in sixteen groups of four separated by hyphens
  (`XXXX-XXXX-...-XXXX`). Hyphens and case are ignored when entering it. It is
  never emailed or uploaded; losing both password and recovery key makes the
  vault permanently unreadable.
- `passwordKey` seals the vault key with XChaCha20-Poly1305:
  - key = password key;
  - nonce = random 24 bytes;
  - AAD = UTF-8 `elfsync-vault-key:v1:<vaultId>:password`;
  - plaintext = the 32-byte vault key.
- `recoveryKey` seals the vault key the same way:
  - key = the 32 raw recovery-key bytes;
  - AAD = UTF-8 `elfsync-vault-key:v1:<vaultId>:recovery`.
- `keyVerifier` (optional, written by 1.0.0) checks a vault key remembered by
  Electron `safeStorage` without the password:
  - key = object key derived from the vault key with object ID
    `vault-key-verifier` (see the key derivation below);
  - AAD = UTF-8 `elfsync-vault-key-check:v1:<vaultId>`;
  - plaintext = UTF-8 `<vaultId>`.
- A normal password change derives a new password key with a new salt and
  rewrites `vault.json`; the vault key, content objects and recovery key
  wrapping do not change. **Replace vault key** generates a new 32-byte vault
  key, re-encrypts and re-uploads every object under new object IDs, replaces
  `vault.json`, records and snapshots, and issues a new recovery key.

## Encrypted object envelope

Every encrypted file, record and snapshot is a UTF-8 JSON envelope:

```json
{
  "format": "elfsync-object",
  "version": 1,
  "algorithm": "xchacha20poly1305-ietf",
  "objectId": "obj_0123456789abcdef01234567",
  "nonce": "<base64 24 random bytes>",
  "ciphertext": "<base64 ciphertext || 16-byte tag>"
}
```

### Object key derivation

For object ID `objectId` and 32-byte vault key `VK`:

```text
key = crypto_generichash(
  outLen = 32,
  message = UTF-8("elfsync-object-key-v1:" + objectId),
  key = VK
)
```

`crypto_generichash` is libsodium's keyed BLAKE2b-256. The object ID is not
secret.

### AEAD binding

```text
AAD = UTF-8("elfsync-object:v1:" + objectId)
ciphertext_with_tag = crypto_aead_xchacha20poly1305_ietf_encrypt(
  plaintext, AAD, secret_nonce = null, nonce, key
)
```

Decryption derives the key from the envelope's `objectId`, authenticates with
the matching AAD, parses the plaintext JSON payload, and then checks:

1. payload `format` and `version` are known and expected for the caller;
2. payload `objectId` equals the envelope `objectId`;
3. for files, payload `path` equals the expected storage path from the version
   record;
4. for files, base64-decoded length equals `size` and SHA-256 equals
   `contentHash`.

Any failure is treated as an integrity/authentication failure. Restore refuses
the object and reports the previous usable version ID when one exists.

### Published test vector

The crypto implementation is tested in `spec/unit/crypto.test.ts` against the
developer-friendly AEAD_XCHACHA20_POLY1305 vector in Appendix A.3.1 of
`draft-irtf-cfrg-xchacha-03` (key, nonce, AAD, plaintext, ciphertext and tag all
match), plus tamper, wrong-AAD and key-swap rejection tests.

## Payloads

All payloads are plaintext JSON encrypted inside the envelope above.

### File payload (`files/`, `history/`, `deleted/`)

```json
{
  "format": "elfsync-file",
  "version": 1,
  "objectId": "obj_...",
  "path": "files/OFFICE-PC/C/Users/Name/Documents/notes.txt.enc",
  "contentHash": "<sha256 hex of the plaintext bytes>",
  "size": 1234,
  "modifiedTime": "2026-12-23T13:04:00.000Z",
  "data": "<base64 of the original file bytes>"
}
```

`path` is the storage path at the time the version was uploaded. When an object
is later moved to `history/` or `deleted/`, its payload is unchanged; decryption
continues to expect the original `path` from the version record. Empty files are
valid (`size: 0`, `data: ""`).

### Change record payload (`records/<device-id>/<recordNo>.json.enc`)

```json
{
  "format": "elfsync-record",
  "version": 1,
  "objectId": "rec_<deviceId>_<recordNo>",
  "path": "records/<deviceId>/000042.json.enc",
  "deviceId": "<device-id>",
  "recordNo": 42,
  "createdAt": "2026-12-23T13:04:05.000Z",
  "ops": [
    { "type": "upsertItem", "item": { "...": "Item record" } },
    { "type": "upsertFile", "file": { "...": "File record" } },
    { "type": "upsertVersion", "version": { "...": "Version record" } },
    { "type": "removeVersion", "versionId": "ver_...", "at": "..." },
    { "type": "removeFile", "fileId": "file_...", "at": "..." },
    { "type": "removeItem", "itemId": "item_...", "at": "..." },
    { "type": "upsertDevice", "device": { "...": "Device record" } }
  ]
}
```

Records are idempotent upserts/removals applied in chronological order
(`createdAt`, then `deviceId`, then `recordNo`). Removed IDs are kept as
tombstones so an older replayed record cannot resurrect them. Items carry
`updatedAt` and files carry `updatedAt`; stale upserts are ignored.

Record fields:

- **Item**: `id`, `type` (`file`/`folder`), `name`, `mode` (`backup`/`sync`),
  `ownerDeviceId`, `remoteBase` (folder path under the vault root),
  `originalRoot` (owner's root directory; the parent directory for a single-file
  item), `localPaths` (path per device), `ignoreRules`, `active`, timestamps.
- **File**: `id`, `itemId`, `relativePath` (POSIX path relative to the item
  root; a single-file item uses its basename), timestamps.
- **Version**: `id`, `fileId`, `itemId`, `deviceId`, `parentVersionIds`,
  `baseVersionId`, `contentHash`, `size`, `modifiedTime`, `createdAt`,
  `deleted`, `objectId`, `storageId`, `objectPath`, `versionGroupId`,
  `windowStart`, `kind` (`normal`, `merge`, `resolution`, `tombstone`,
  `conflict-copy`), optional `mergeOf` and `fromVersionId`.
- **Device**: `id`, `name`, `createdAt`, `lastSeen`, `latestRecordNo`.

`storageId` is an opaque destination ID (for Google Drive, the Drive file ID).
It is encrypted inside the record. `objectPath` is the payload path expected
during decryption. `parentVersionIds` form a version DAG; `getHeads` returns
the versions that are not a parent of another version. Two different heads on a
file represent a Sync conflict. A `tombstone` version has `deleted: true` and no
content object.

### Snapshot payload (`snapshots/<device-id>/<recordNo>.json.enc`)

```json
{
  "format": "elfsync-snapshot",
  "version": 1,
  "objectId": "snap_<deviceId>_<recordNo>",
  "path": "snapshots/<deviceId>/000042.json.enc",
  "deviceId": "<device-id>",
  "recordNo": 42,
  "createdAt": "2026-12-23T13:04:05.000Z",
  "items": [],
  "files": [],
  "versions": [],
  "devices": {},
  "removedItemIds": {},
  "removedFileIds": {},
  "removedVersionIds": {}
}
```

A snapshot is an encrypted full index at a record number. Rebuild loads the
latest readable snapshot (by storage modified time), then replays all readable
records in chronological order, which converges on the same index even if a
snapshot is older than some records. Losing the local database loses no
backed-up data.

## Version history and retention

- Versions are counted in groups. `windowStart` is the first save time in the
  group; saves less than 10 minutes after `windowStart` reuse the same
  `versionGroupId`. Every change is still uploaded, but the UI history and
  retention count the group as one version.
- The default retention is 10 groups per file, counting the current group. When
  a new group pushes the count over 10, the oldest group's versions and their
  content objects are removed; nothing else is removed. Heads and bases pinned
  by an open Sync conflict are kept.
- A deletion creates a `tombstone` version and moves the latest content object
  to `deleted/`. The file remains visible to restore with all versions. If it
  reappears at the same path, the countdown is cancelled. After 90 days (default)
  the file and all its remaining versions/objects are removed.

## Sync conflicts (format-level)

- A version's `parentVersionIds`/`baseVersionId` record the starting version.
  Clock times are shown in the UI but never pick a winner.
- If two heads have identical content hashes, a resolution version closes the
  conflict automatically.
- For text with an available text base, a clean three-way line merge creates a
  `merge` version whose parents are both heads. Same-line conflicts stay open as
  two heads until the user saves a `resolution` version; conflict markers are
  never written into the real file.
- For non-text content or a missing base, keep-both creates a `conflict-copy`
  file named like `budget (conflict from OFFICE-PC 2026-12-23).xlsx` and a
  resolution version for the original file.
- Deletion against an edit is a conflict; the edited content stays materialized
  while the user decides between keeping it or accepting the deletion.

## Offline decryption

The offline tool needs no Google sign-in and no network access.

- **One downloaded encrypted file + `vault.json`**: the tool unlocks the vault
  key with the password or recovery key, authenticates the envelope with its
  Object ID, verifies the SHA-256 hash, and writes the original bytes. Because
  there is no version record in this mode, it trusts the envelope's Object ID
  and checks the hash stored inside the authenticated payload.
- **Whole downloaded backup folder**: the tool reads `vault.json`, decrypts
  snapshots and records to rebuild the file/version index, maps each version's
  `objectId` to downloaded `.enc` files by reading the clear envelope Object ID,
  then verifies every chosen version by AEAD, expected Object ID, payload path
  and content hash. Listing shows current, older and deleted versions. Deleted
  files are left out of `--all` unless selected individually.

Commands:

```text
elfsync-decrypt --file notes.txt.enc --vault vault.json --output notes.txt
elfsync-decrypt --folder ./ElfSync --list
elfsync-decrypt --folder ./ElfSync --all --output ./restored
elfsync-decrypt --folder ./ElfSync --file-id <fileId> [--version <versionId>] --output ./out.txt
```

Credentials can be passed with `--password`/`--recovery-key`, environment
variables `ELFSYNC_PASSWORD`/`ELFSYNC_RECOVERY_KEY`, or entered interactively.
In an installed Windows build the tool is at
`resources\decrypt-tool\elfsync-decrypt.cmd`; from the repository build it is
`node dist/decrypt-cli/elfsync-decrypt.cjs`.

## Format versioning

`version: 1` appears in `vault.json` and in every encrypted object envelope and
payload. The app never silently upgrades or overwrites a newer format: it stops
and asks the user to update. Future formats must keep old readers from writing
to a vault they do not fully understand.
