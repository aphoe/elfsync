# ElfSync security model and limits

ElfSync encrypts file contents and change records on the user's computer before upload. The storage provider sees file and folder names, approximate sizes and change times, not readable contents or change records.

## What the storage provider can see

- For Google Drive today: file and folder names, approximate sizes, change times, Drive object IDs and locked vault metadata. File contents and change records are encrypted. Do not put secrets in file or folder names.
- A plain `README.txt`, `vault.json` and `.enc` file names stay readable at the destination. `README.txt` contains recovery instructions and the source link; it never contains keys or content.
- Change records stay encrypted because they contain content hashes that could help someone guess a short secret.

## Cryptography and integrity

- No custom cryptography is written. File contents and records use XChaCha20-Poly1305 IETF AEAD from libsodium (`libsodium-wrappers-sumo`). Passwords are stretched with Argon2id13 at 256 MiB and 3 passes by default. Per-object keys use keyed BLAKE2b-256 and content hashes use Node's SHA-256.
- Every encrypted object is bound to its own Object ID and format version through the derived key and AEAD associated data. A swapped object, altered byte or object from another vault fails authentication.
- The original storage path is inside the encrypted file payload as well. Decryption refuses a payload whose path does not match the expected path from the version record.
- Restore refuses altered, swapped, wrong-version or wrong-path objects and offers the previous usable version when one exists. The offline tool applies the same checks.
- Content objects upload before the record that names them. An interrupted upload can leave an unused object, never a broken record. Orphan cleanup waits 7 days by default.
- A vault or object with an unknown newer format is refused; the app stops reading and writing and asks for an update.
- Passwords created or changed in the current app need at least 12 characters, one capital letter, one number and one symbol. The same rules are enforced in the engine and UI. Existing vaults with older passwords still unlock.
- A normal password change re-locks the vault key and does not re-upload files; the recovery key stays valid. **Replace vault key** re-encrypts and re-uploads every content object, replaces records, snapshots and vault metadata, issues a new recovery key, and permanently deletes the old vault object so Drive does not keep the old locked key as a revision.
- Losing both the password and the recovery key makes the backup permanently unreadable. While any computer is still unlocked, its user can set a new password and create a new recovery key.

## Where keys live

| Key | Purpose | Where it lives |
| --- | --- | --- |
| Vault key | Random 256-bit key from which file, record and snapshot keys are derived | At the destination only in locked form |
| Password key | Derived from the password with Argon2id; unlocks the vault key | Never stored |
| Recovery key | Random 256-bit key; also unlocks the vault key | Only with the user |

The recovery key is 64 uppercase hexadecimal characters in sixteen groups of four. It is offered as a file and a printable page, never emailed or uploaded. The app warns if the user saves it inside a protected folder.

Keep the Google password, its two-step backup codes and the recovery key somewhere outside the protected folders and outside Google Drive. If they exist only inside the backup, a dead laptop locks the owner out of both.

## What stays on the computer

- Original files are unencrypted on disk. ElfSync does not defend against malware running as the same user.
- With Remember password on, Electron `safeStorage` stores the vault key, not the password. On Windows, `safeStorage` uses DPAPI; it protects against other Windows users but not other programs running as the same user. See [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage).
- BitLocker or device encryption is recommended for a stolen laptop.
- Keys, recovery keys, file contents and full paths are never written to logs or crash reports. Activity shows relative paths and messages only.
- The renderer never receives the vault key or refresh token; it talks to the main process through a checked preload API. The renderer is sandboxed with context isolation on, Node integration off and a strict content security policy.
- Test hooks are gated behind explicit test environment variables and never expose real user data.

## Google Drive specifics

- Only the `drive.file` scope is requested. ElfSync can see and manage files and folders it creates or that the user opens with it; it cannot see the rest of the user's Drive.
- Sign-in uses the system browser, a temporary `127.0.0.1` loopback listener and PKCE S256. The refresh token is stored with `safeStorage`.
- While a Google OAuth project is in **Testing**, Google expires authorizations and refresh tokens after 7 days. Publish the app as **In production** before real use.
- File access belongs to the Google project that created the files. See the project ownership trap in [GOOGLE_SETUP.md](GOOGLE_SETUP.md).
- When Drive is full, uploads stop, the queue is kept and the user is told. ElfSync never deletes history early to make room. Rate-limit and server errors retry with increasing, randomised delays.

## Windows specifics

- The current build is Windows 10/11 x64. Electron 38 is pinned to keep Windows 10 support. There is no macOS or Linux build yet; both are planned.
- The installer is unsigned, so Windows SmartScreen warns new users until an owner-supplied certificate is configured with `CSC_LINK` / `CSC_KEY_PASSWORD` in electron-builder. No certificate is committed. Automatic updates are built in but disabled; `ELS_ENABLE_UPDATES=1` switches them on only if packaged and a signed release exists.
- Closing the window hides ElfSync to the Windows system tray by default. Start with Windows and Keep running in the tray can be changed in Settings. Tray status shows idle, an animated ElfSync loader while backup or sync is running, paused or needs attention. Windows toast notifications are not shown; a single ElfSync tray balloon appears when a backup finishes, and conflicts, lost Google access, stale backups and failure alerts stay in the app's banners and Activity view.
- The optional Explorer context menu writes per-user registry entries under `HKCU\Software\Classes\*\shell\ElfSync` and `HKCU\Software\Classes\Directory\shell\ElfSync`; it needs no administrator rights, is enabled by default, is removed when switched off in Settings, and the uninstaller removes the keys. Right-clicking a file or folder only passes that path to ElfSync's normal checked `addItem` flow in Backup mode.
- Startup shows a frameless splash for at least 4 seconds before the main window opens, with a safety timer so a startup problem cannot leave only the splash visible.

## What ElfSync does not protect against

- Malware, a compromised account or another program running as the same user on the computer can read original files, the unlocked vault or the remembered vault key.
- File and folder names and metadata are visible to the storage provider and anyone with access to the backup folder. Do not put secrets in names.
- Someone with write access to the storage account can delete or alter ciphertext. Tampering is detected on restore, but availability depends on the storage provider's trash or version recovery and local copies.
- Losing both the password and the recovery key has no recovery path. There is no email reset.
- ElfSync is not a real-time co-editing tool and does not provide sharing features. The offline decryption tool protects confidentiality and integrity but does not hide the file it writes to disk.

## Known limits

### General

- Setup interruption: if the app is closed after the vault is created but before the recovery key is saved and confirmed, the vault uses the password you set; the recovery key can be regenerated later from Settings → Replace vault key using the current password. Complete the recovery-key step before closing setup.
- File sizes and types: default limit is 10 MB per file, raiseable to 100 MB in Settings. Larger files are flagged in the item and Settings/Activity, never silently skipped. File contents up to the limit are fully loaded into memory while encrypting and decrypting; streaming is a possible future improvement.
- Watcher scope: ElfSync only sees changes an editor saves to disk. Links and symlinks are not followed. If a protected folder or drive goes missing, the item pauses and nothing is deleted from the backup. More than 50 files and over 30% changed or vanishing within 5 minutes pauses the item for review.
- Version grouping: every save is uploaded, but saves within the same 10-minute window count as one history entry. Retention prunes the oldest window when more than 10 windows exist.
- Sync conflict tie-breaks: when two different edits conflict and automatic resolution is allowed, a deterministic version-ID order chooses which edit keeps the original name and which becomes a conflict copy; clocks are never used to decide a winner. Conflict markers are never written into the real file.
- A manual "Lock now" button is not exposed in the UI; locking on launch is controlled by Remember and Ask every time settings. The engine supports manual locking.
- Real Google Drive tests, the 8-day token check, the two-Google-project access check, a clean Windows machine install and restore, and signing and publishing are owner actions recorded in [PROGRESS.md](../PROGRESS.md).
- No warranty: do not rely on ElfSync as the only copy of important files until the owner tests listed under **Needs owner** in [PROGRESS.md](../PROGRESS.md) have passed.

### Windows-specific

- Windows 10/11 x64 is the only available platform. The installer on the [releases page](https://github.com/aphoe/elfsync/releases) is unsigned.
- Windows SmartScreen warns new users until signing is configured.
- Remembered vault keys and Google refresh tokens use Electron `safeStorage` (Windows DPAPI), which protects against other Windows users but not other programs running as the same user.
- Mobile apps are not available.

### Google Drive-specific

- Google Drive is the only backup destination available now. More destinations are planned; the engine talks to a storage adapter interface rather than Google APIs.
- Google sees file and folder names, approximate sizes and change times, plus Drive object IDs and locked vault metadata. File contents and change records are encrypted.
- Only `drive.file` access is requested, so ElfSync cannot see the rest of the Drive.
- Testing-mode OAuth tokens expire every 7 days; publish the OAuth app as In production before real use.
- Official builds should use one maintainer-owned Google Cloud project; a build using a different project may not see existing backups.
- Hosted services, sharing and real-time co-editing are not available.

See [RECOVERY.md](RECOVERY.md) for recovery steps, [GOOGLE_SETUP.md](GOOGLE_SETUP.md) for OAuth setup and [FORMAT.md](../FORMAT.md) for the full format and integrity rules.
