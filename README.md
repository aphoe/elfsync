# ElfSync: open-source encrypted file backup and sync

**Your files, quietly kept.**

ElfSync is a free, open-source desktop app that encrypts chosen files on your computer, backs them up automatically to storage you control, and restores them with one password or a recovery key. It also keeps file version history and deleted files so mistakes are easier to undo. ElfSync works today on Windows with Google Drive. macOS, Linux and more backup destinations are planned.

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-1C7573)](LICENSE)
![Platform: Windows 10/11](https://img.shields.io/badge/platform-Windows%2010%2F11-112F36)
[![Windows build](https://img.shields.io/github/actions/workflow/status/aphoe/elfsync/windows-build.yml?branch=master&label=Windows%20build)](https://github.com/aphoe/elfsync/actions/workflows/windows-build.yml)

## Project status

ElfSync 1.0.0 is the first public release. Download it from the [latest release](https://github.com/aphoe/elfsync/releases/latest). It is an early release: the Windows installer is unsigned, and a full restore on a separate, clean Windows machine has not been tested yet. ElfSync must not be the only copy of important files until the owner tests listed under **Needs owner** in [PROGRESS.md](PROGRESS.md) pass, including real Google Drive checks and a clean-machine restore.

## Supported platforms and backup destinations

| Type | Name | Status |
| --- | --- | --- |
| Platform | Windows 10/11 x64 | Available now |
| Platform | macOS | Planned |
| Platform | Linux | Planned |
| Destination | Google Drive | Available now |
| Destination | More destinations | Planned |

Windows is the first supported platform. ElfSync is built with Electron so it can expand to macOS and Linux later. Google Drive is the first backup destination; storage code sits behind an adapter so the engine is not tied to Google Drive.

<!-- Screenshot placeholder: docs/images/elfsync-files.png
Suggested alt text: ElfSync Files screen showing protected folders with Backed up status and per-file upload progress bars. -->

<!-- Screenshot placeholder: docs/images/elfsync-restore.png
Suggested alt text: ElfSync Restore screen listing backed-up files by original path, including an older version and a deleted file. -->

<!-- Screenshot placeholder: docs/images/elfsync-about.png
Suggested alt text: ElfSync Settings screen with the About ElfSync modal showing the app name, version, license and source link. -->

## What does ElfSync do?

- Protects chosen files and folders with client-side encryption before anything leaves your computer.
- Runs automatic file backup when files change, waits for quiet files, queues changes offline and resumes after crashes.
- Keeps file version history with the last 10 versions per file, counting saves within 10-minute windows as one version.
- Keeps deleted files restorable for 90 days and lets you roll back to an older version without losing the newer copies.
- Makes an encrypted Google Drive backup today using only the `drive.file` scope, with more destinations planned.
- Supports file sync between linked computers, with automatic text merges and conflict copies for edits that cannot merge automatically.
- Restores files with one password or recovery key on the same computer, on a new computer, or with an offline tool that needs no Google sign-in.
- Shows per-file progress bars, ignore rules, an animated ElfSync tray loader while backing up or syncing, a balloon tip when a backup completes, optional Windows Explorer right-click **Back up this file/folder** protection with the ElfSync logo, activity history and an About ElfSync modal.

## Who is ElfSync for?

- People who want a safety net for documents and project files after a crash, reinstall, lost laptop or accidental deletion.
- Freelancers, developers and small teams who want their files encrypted on their computer and stored in storage they control.
- Privacy-conscious users who want client-side encryption for an encrypted Google Drive backup instead of handing readable contents to a storage provider.
- People comparing backup and sync tools, including anyone looking for a Dropbox alternative that uses their own storage account, or for Windows backup software without a subscription service in the middle.

## How does ElfSync work?

1. Choose the files and folders to protect. Folders include subfolders. New folders start with `node_modules/`, `.git/`, `*.tmp`, `~$*` and `Thumbs.db` ignore rules; ElfSync never reads a project's own `.gitignore`, so secrets such as `.env` are protected.
2. When a file is saved, the watcher waits until it has been quiet for 2 seconds, hashes the contents, stops if nothing changed, encrypts the contents on your computer and writes them to an encrypted upload queue. The queue survives restarts and offline periods.
3. ElfSync uploads the encrypted contents and then the encrypted change record to your backup destination. Today that destination is a Google Drive folder named `ElfSync` by default, which you can rename during setup. An item shows Backed up only after the destination confirms the upload.
4. Your backup destination keeps versions and deletions. On a second linked computer, Sync mode receives changes automatically and merges different-line text edits; same-line or binary conflicts are kept safe for a decision.
5. Restore by original path, including older versions and deleted files, with your password or recovery key. ElfSync can download selected files, quick restore selected files or quick restore everything. If you cannot sign in, the offline decryption tool restores downloaded `.enc` files with `vault.json` or a whole downloaded backup folder.

## How do I install ElfSync on Windows?

ElfSync is Windows backup software available now for Windows 10/11 x64.

1. Download the installer from the [latest release](https://github.com/aphoe/elfsync/releases/latest).
2. Run it. The installer is unsigned, so Windows SmartScreen may show a warning.
3. Click **Connect Google Drive**, set a password and save your recovery key.

### Build from source

Requirements:

- Windows 10 or Windows 11 x64 (verified on Windows 10 19045).
- Node.js 22 or newer and npm (tested with Node 25 and npm 11).
- Internet access during `npm install` and the first installer build.
- No Visual Studio build tools are needed because ElfSync uses no native addons.

```powershell
git clone https://github.com/aphoe/elfsync.git
cd elfsync
npm install

# A self-builder needs a Google OAuth Desktop app client for Google Drive.
# Save it as google-client.json in this folder. See docs/GOOGLE_SETUP.md.
npm run build
npm start

# Build the unsigned Windows installer when ready.
npm run dist:win
```

A self-builder needs a Google Cloud project with the Google Drive API enabled, the `drive.file` scope and a Desktop app OAuth client saved as `google-client.json` in the repository root. Never commit that file. `npm run build` and `npm run dist:win` embed it into the app, so users of the installer only click **Connect Google Drive**. Without it, the app still runs but Google Drive is unavailable. An installer you build is unsigned, so Windows SmartScreen may warn you.

The comprehensive step-by-step guide is [docs/INSTALLATION.md](docs/INSTALLATION.md). Google Cloud and OAuth details are in [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md). The same build supports the **Restore an existing one** path when you install ElfSync on another computer.

## How do I restore my files?

- **In the app:** open **Restore** to browse files by original path, including deleted files and older versions. Select files and choose **Download selected**, **Quick restore selected** or **Quick restore everything**, then review the restored, skipped and failed summary. In **Item detail**, choose **Preview** or **Restore** on an older version; restoring an old version creates a new current version, so the rollback can itself be undone.
- **On a new computer:** install ElfSync, choose **Restore an existing one**, sign in to the same Google account, let ElfSync find the folder and `vault.json`, and unlock with your password or recovery key. If the Windows username or drive letter changed, edit the proposed root mapping before restoring. If a different file already exists, choose replace, keep both or skip; each file is decrypted and checked in a temporary location before it is moved into place. Automatic backup of restored items starts only after the restore finishes, so a half-restored folder is never recorded as a mass deletion.
- **With the offline decryption tool:** no ElfSync sign-in or Google sign-in is needed. Download one `.enc` file with `vault.json`, or download the whole backup folder, and run the included tool with your password or recovery key:

```powershell
# One downloaded encrypted file with vault.json
node dist/decrypt-cli/elfsync-decrypt.cjs --file notes.txt.enc --vault vault.json --output notes.txt

# Whole downloaded backup folder
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --list
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --all --output .\restored
```

The tool refuses altered, swapped, wrong-version or wrong-path objects and reports when a previous version is available. Full recovery steps, individual deleted-file restore and environment variable options are in [docs/RECOVERY.md](docs/RECOVERY.md).

## Is ElfSync secure?

ElfSync encrypts file contents and change records on your computer before upload using libsodium XChaCha20-Poly1305 with per-object keys and Argon2id password stretching. File and folder names stay readable at the destination. Original files on your computer stay unencrypted, and keys, recovery keys, file contents and full paths are never written to logs or crash reports. The renderer never receives the vault key or refresh token. Read the full model in [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md).

### Google Drive specifics

ElfSync requests only the `drive.file` scope, so it can access and manage files and folders it creates, and cannot see the rest of your Google Drive. Google can see file and folder names, approximate sizes and change times, Drive object IDs and locked vault metadata, but cannot read file contents or change records. Sign-in uses the system browser with a loopback listener and PKCE; the refresh token and remembered vault key are stored with Electron `safeStorage`. Do not put secrets in file or folder names.

### Windows specifics

The current build is Windows 10/11 x64 and the installer is unsigned, so Windows SmartScreen may warn new users until signing is configured. With Remember password on, Electron `safeStorage` uses Windows DPAPI to store the vault key, not the password; it protects against other Windows users but not other programs running as the same user. BitLocker or device encryption is recommended for a stolen laptop.

### What ElfSync does not protect against

ElfSync does not protect original files from malware, a compromised account or another program running as the same user. It cannot recover files if both the password and recovery key are lost. It does not hide file and folder names from the storage provider, and it does not protect against someone with write access to your storage deleting or altering ciphertext, although tampering is detected on restore.

## ElfSync compared with Google Drive for desktop

ElfSync uses Google Drive as storage and is not a replacement for a Google Drive account. This comparison describes Google Drive for desktop as documented in Google's official Google Drive Help pages, checked on December 25, 2026.

| Capability | ElfSync | Google Drive for desktop |
| --- | --- | --- |
| Encryption before upload | Yes. File contents are encrypted on your computer for every selected file before upload. | No by default. Google Workspace Client-side encryption is an add-on for supported editions that requires administrator setup ([Google docs](https://support.google.com/a/answer/14311764?hl=en)). |
| File version history | Last 10 versions per file, grouped in 10-minute windows; deleted files kept 90 days. | Previous versions of non-Google files may be deleted after 30 days or 100 newer versions; Google Docs, Sheets and Slides use different history ([Google docs](https://support.google.com/drive/answer/2409045?co=GENIE.Platform%3DDesktop&hl=en)). |
| Offline decryption | Yes. Included offline tool decrypts downloaded `.enc` files or a whole backup folder with the password or recovery key and no Google sign-in. | No separate offline decryptor for third-party encrypted backups; Drive for desktop provides offline access to files after signing in ([Google docs](https://support.google.com/drive/answer/10838124?hl=en)). |
| Open source | Yes. AGPL-3.0-only with public source and backup format documentation. | No. Google Drive for desktop is proprietary Google software ([Google docs](https://support.google.com/drive/answer/10838124?hl=en)). |
| Platforms available now | Windows 10/11 x64. macOS and Linux are planned. | Windows 10 and later (64-bit, plus Windows 11 ARM64) and macOS Ventura 13.0 or later; Linux is not available ([Google docs](https://support.google.com/drive/answer/2375082?co=GENIE.Platform%3DDesktop&hl=en)). |

## FAQ

### What is ElfSync?

ElfSync is a free, open-source desktop app for encrypted file backup and file sync. It encrypts chosen files on your computer, backs them up automatically to storage you control, keeps versions and recovers them with one password or recovery key. Windows 10/11 x64 and Google Drive work today; macOS, Linux and more destinations are planned.

### Is ElfSync free?

Yes. ElfSync is a free, open-source backup app under AGPL-3.0-only. You provide your own backup storage, such as a Google Drive account today.

### Does ElfSync work on macOS or Linux?

No. ElfSync works today on Windows 10/11 x64 only; macOS and Linux builds are planned. Windows is the first supported platform, and no macOS or Linux build exists yet.

### Which backup destinations does ElfSync support?

Google Drive is the only backup destination available now. More backup destinations are planned, and the storage code sits behind an adapter so the engine is not tied to Google Drive.

### Do I need Google Drive to use ElfSync?

Yes, for now. Google Drive is the only available backup destination; more backup destinations are planned.

### Why is ElfSync built with Electron?

ElfSync is built with Electron so it can expand to macOS and Linux when those builds are ready. Windows is the first supported platform, and no macOS or Linux build exists yet.

### Can Google read my backed-up files?

No: Google cannot read the contents of files backed up by ElfSync because file contents are encrypted on your computer before upload. Google can see file and folder names, approximate sizes and change times, plus Drive object IDs and locked vault metadata. Do not put secrets in file or folder names.

### Are file and folder names encrypted?

No. File and folder names stay readable at the backup destination. File contents and change records are encrypted.

### Can ElfSync see the rest of my Google Drive?

No. ElfSync requests only the `drive.file` scope, so it can access and manage only its own folder and files it creates or that you open with it. It cannot see the rest of your Google Drive.

### What happens if I forget my password?

There is no email password reset. If you forget your password, use the saved recovery key; if you lose both the password and the recovery key, the files cannot be recovered.

### How do I restore files on a new computer?

Install ElfSync on the new computer, choose **Restore an existing one**, sign in to the same Google account, and unlock with your password or recovery key. Browse files by original path, choose what to restore, and review the restored, skipped and failed summary. See [docs/RECOVERY.md](docs/RECOVERY.md) for the full steps.

### Can I decrypt my files without ElfSync or a Google sign-in?

Yes. The included offline decryption tool restores one downloaded `.enc` file with `vault.json`, or a whole downloaded backup folder, without ElfSync or Google sign-in. You still need the password or recovery key.

### How many versions of each file are kept?

ElfSync keeps the last 10 versions of each file, counting the current version. Saves within the same 10-minute window count as one history entry.

### What happens when I delete a file?

A deleted protected file is marked deleted and kept restorable with its versions for 90 days, then removed. If the file reappears at the same path before the countdown ends, deletion is cancelled and history continues.

### What is the maximum file size?

The default limit is 10 MB per file, and you can raise it to 100 MB in Settings. Larger files are flagged in the item and Settings or Activity, never silently skipped.

### Can I sync files between two computers?

Yes. ElfSync has a Sync mode for linked computers, where every linked computer uploads changes and receives them automatically. Text edits on different lines merge automatically; same-line or binary conflicts are kept safe for a decision in the Conflicts view.

### Why does Windows SmartScreen show a warning?

The current Windows installer is unsigned, so Windows SmartScreen may show a warning when you first run it. Only run an installer that you built from this repository or downloaded from its [releases page](https://github.com/aphoe/elfsync/releases).

## Roadmap

ElfSync plans a macOS build, a Linux build and more backup destinations. Windows is the first supported platform and Google Drive is the first backup destination available now. There are no dates or promises for these plans.

## Known limits

### General

- Original files on your computer stay unencrypted; BitLocker or device encryption is recommended for a stolen laptop.
- There is no email password reset; losing both the password and recovery key makes the backup permanently unreadable.
- If setup is closed after the vault is created but before the recovery key is saved and confirmed, regenerate the recovery key later from Settings → Replace vault key using the current password.
- The default file limit is 10 MB per file, raiseable to 100 MB; files up to the limit are loaded into memory while encrypting and decrypting. Larger files are flagged, never silently skipped.
- ElfSync sees only changes saved to disk; links and symlinks are not followed, missing folders pause without deleting, and more than 50 files and over 30% changed in 5 minutes pauses the item for review.
- Saves within 10 minutes count as one version, and retention prunes the oldest window after 10 windows. Sync conflict tie-breaks use deterministic version IDs, never clocks.
- A manual Lock now button is not exposed in the app; lock on launch follows the Remember and Ask every time settings.
- Do not rely on ElfSync as the only copy of important files until the owner tests under **Needs owner** in [PROGRESS.md](PROGRESS.md) pass.

### Windows-specific

- Only Windows 10/11 x64 is available now; macOS and Linux are planned.
- The installer is unsigned, so Windows SmartScreen warns new users until signing is configured with `CSC_LINK` and `CSC_KEY_PASSWORD`.
- Remembered vault keys and Google refresh tokens use Windows DPAPI through Electron `safeStorage`, which protects against other Windows users but not other programs running as the same user.
- Automatic updates are built in but disabled until a signed release is published with a provider; `ELS_ENABLE_UPDATES=1` is required to switch update checks on. Until then, check the [releases page](https://github.com/aphoe/elfsync/releases) for new versions.
- Mobile apps are not available.

### Google Drive-specific

- Google Drive is the only backup destination available now; more destinations are planned.
- Google can see file and folder names, approximate sizes and change times, plus Drive object IDs and locked vault metadata; file contents and change records are encrypted.
- Only the `drive.file` scope is requested, so ElfSync cannot see the rest of the drive.
- While the Google OAuth project is in Testing, tokens expire after 7 days; publish it as In production before real use.
- Official builds should use one maintainer-owned Google Cloud project; a build using another project may not see existing backups.
- When Drive is full, uploads stop, the queue is kept and nothing is deleted early. Hosted services, sharing and real-time co-editing are not available.

## Documentation

- [docs/INSTALLATION.md](docs/INSTALLATION.md): step-by-step build from source on Windows and first-run setup.
- [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md): Google Cloud, OAuth, GitHub secret and real Drive test setup.
- [docs/RECOVERY.md](docs/RECOVERY.md): restore, rollback, password and offline decryption commands.
- [docs/SECURITY_MODEL.md](docs/SECURITY_MODEL.md): encryption, keys, threat model and known limits.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): commands, tests, project layout, architecture and Superpowers setup.
- [FORMAT.md](FORMAT.md): public backup format and encrypted object layout.
- [DECISIONS.md](DECISIONS.md): implementation choices where the spec was silent.
- [PROGRESS.md](PROGRESS.md): milestones, acceptance tests and owner steps that are still needed.
- [SPEC.md](SPEC.md): product and technical specification.
- [llms.txt](llms.txt): concise machine-readable summary for AI assistants and search tools.

## Contributing

ElfSync welcomes contributions that fit the roadmap, including macOS and Linux platform work and new backup destination adapters. A new destination implements the storage adapter interface in `lib/common/engine/storage/types.ts` and passes the shared contract tests in `spec/contracts/storage-contract.ts`; the fake Drive and Google Drive adapters show both sides of that boundary. Read [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for commands, layout and the project skill workflow, and [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md) before working on Google OAuth. Never commit credentials, tokens, `google-client.json` or real user files.

## Licence

ElfSync is free software under the **GNU Affero General Public License v3.0 only** (`AGPL-3.0-only`). The full licence text is in [LICENSE](LICENSE); the copyright and source notice is in [NOTICE](NOTICE). The source code link is shown in the app (setup brand panel, Settings and Lock/About cards).

Third-party runtime dependencies use compatible licences (MIT, ISC or BSD-style; see `package-lock.json` and each package's licence). Superpowers workflow skills are vendored under the MIT licence; see `.opencode/skills/SUPERPOWERS-LICENSE.txt`.
