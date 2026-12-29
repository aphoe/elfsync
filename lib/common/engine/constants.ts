import type { Settings } from './types';

export const APP_NAME = 'ElfSync';
export const APP_TAGLINE = 'Your files, quietly kept.';
export const DEFAULT_ROOT_NAME = 'ElfSync';
export const SOURCE_URL = 'https://github.com/aphoe/elfsync';
export const LICENSE_NAME = 'AGPL-3.0-only';
export const FORMAT_VERSION = 1;

/** Every owner-tunable default lives in this one module (SPEC section 11). */
export const DEFAULT_SETTINGS: Settings = Object.freeze({
  startWithWindows: true,
  keepRunningInTray: true,
  explorerContextMenu: true,
  rememberPassword: true,
  askPasswordOnStart: false,
  maxFileSizeBytes: 10 * 1024 * 1024,
  maxFileSizeLimitBytes: 100 * 1024 * 1024,
  versionsToKeep: 10,
  keepDeletedDays: 90,
  notifyAfterHours: 24,
  syncPollSeconds: 15,
  quietSeconds: 2,
  versionGroupMinutes: 10,
  massDamageWindowMinutes: 5,
  massDamageMinFiles: 50,
  massDamageRatio: 0.3,
  reconcileMinutes: 60,
  orphanCleanupDays: 7,
  monthlyRestoreCheck: false,
});

export const README_BACKUP_TEXT = `ElfSync backup folder
=====================

Your files are quietly kept here, encrypted on your computer before upload.
Google and anyone with access to this Drive folder can see file and folder
names, approximate sizes and change times, but cannot read file contents.

WHAT IS HERE
- vault.json: format version, salt and the locked vault keys.
- files/: the current encrypted version of every file (.enc added to its name).
- history/: older encrypted versions.
- deleted/: files removed from a protected item, kept for 90 days.
- records/: encrypted change records, one set per computer.
- snapshots/: encrypted full index used for fast restore.

RESTORE WITH THE ELFSYNC APP
1. Install ElfSync on the new computer and choose "Restore an existing one".
2. Sign in to the same Google account and open this ElfSync folder.
3. Enter your encryption password, or use your recovery key.
4. Choose the files and restore them. Deleted files and older versions can be
   selected individually.

WITHOUT THE APP OR GOOGLE SIGN-IN
Download the small ElfSync decryption tool and this whole folder (or one
encrypted file plus vault.json). You do not need Google sign-in.
- One file: keep its original name minus ".enc" in mind, download the .enc file
  and vault.json, then run:
    elfsync-decrypt --file path/to/notes.txt.enc --vault path/to/vault.json --output restored.txt
- Whole folder: download the backup folder, then run:
    elfsync-decrypt --folder path/to/ElfSync --list
    elfsync-decrypt --folder path/to/ElfSync --output path/to/restore --all
The tool asks for your password or recovery key and saves the original files.

Source code and the public backup format:
${SOURCE_URL}

KEEP THESE OUTSIDE THE BACKUP
- Your encryption password is not stored anywhere and cannot be reset.
- Your recovery key is only in your hands. ElfSync never emails or uploads it.
- Do not save the recovery key inside a protected folder: it would be locked
  inside the vault it is meant to open.
- Keep your Google password, two-step backup codes and recovery key somewhere
  outside this backup. Losing both the password and recovery key makes this
  backup permanently unreadable.
- File and folder names are visible in Drive. Do not put secrets in names.
`;

export const BACKUP_FORMAT_VERSION = 1;
