# ElfSync: product and technical spec

Dec 23, 2026 · @Afolabi Legunsen

**Your files, quietly kept.**

ElfSync is a Windows 10 desktop app, built in Electron, that watches chosen files and folders and copies every change to storage the user controls, within seconds. Google Drive is the first supported destination, and the design allows others later. File contents are encrypted before they leave the machine, while file and folder names stay readable at the destination. After a crash, format or lost laptop, the owner installs the app elsewhere, enters one password and gets the files back.

## 1. Scope and decisions

These decisions are settled. Values marked “proposed” elsewhere in this spec are defaults to build with. The owner may change them later.

| Area | Decision |
| --- | --- |
| Platform | Electron. Windows 10 first; Mac and Linux builds later |
| Backup target | Google Drive in the first phase, in one folder the app creates. Other destinations later |
| Drive access | The app’s own files only, never the whole Drive |
| Encryption | File contents encrypted on the machine, unlocked by a password. File and folder names stay readable |
| Forgotten password | A recovery key, saved as a file or printed. No email reset |
| Modes | Backup or Sync, chosen per file or folder |
| Sync conflicts | Git-style merge for text; keep both copies for other files |
| Version history | Last 10 versions of each file; saves within 10 minutes count as one |
| Deleted files | Kept in the backup for 90 days, then removed |
| Folders | Include subfolders, with ignore rules |
| File size | Usually kilobytes; designed for up to 10 MB per file |
| Tray and start with Windows | On by default; can be switched off |
| Password on start | Remembered by default; can be set to ask every time |
| Distribution | Open source under AGPL-3.0, for other people to install and set up |

**Not in version 1:** Mac and Linux builds, mobile apps, destinations other than Google Drive, a paid hosted service, sharing with other people, and real-time co-editing.

## 2. User experience

### First run

1. Choose **Start a new backup** or **Restore an existing one**.
2. Sign in to Google in the default browser, then return to the app.
3. Confirm the name of the Drive folder. The app creates it.
4. Set an encryption password. The screen states that nobody can reset it.
5. Save the recovery key as a file, print it, or both. Setup continues only after the user retypes the last 6 characters.
6. Add the first file or folder.

### Main window

| Screen | What it does |
| --- | --- |
| Files | Lists every protected item with its path, mode, status and last backup time. Add by button or drag and drop |
| Item detail | Version history, preview, restore, change mode, ignore rules, stop protecting |
| Conflicts | Lists files that need a decision and opens the merge view |
| Restore | Browses the backup by original path, including deleted files |
| Activity | Recent uploads, restores, errors and retries |
| Settings | Account, security, startup, limits, notifications |

Each item shows one status: **Backed up**, **Uploading**, **Waiting for connection**, **Paused**, **Conflict** or **Error**. “Backed up” appears only after Drive confirms the upload.

### Tray

Closing the window leaves the app running in the tray. The icon shows idle, working, paused or needs attention. Its menu has Open, Pause, Resume, Back up now and Quit.

The app sends a Windows notification for conflicts, for lost Google access, and when no backup has succeeded for 24 hours (proposed). Routine uploads are silent.

### Settings

| Setting | Default |
| --- | --- |
| Start with Windows | On |
| Keep running in the tray | On |
| Remember password on this computer | On |
| Maximum file size | 10 MB; larger files are flagged, never skipped silently |
| Versions to keep | 10 |
| Keep deleted files for | 90 days |

Stopping protection of an item asks whether to keep or remove its existing backup. Keep is the default.

## 3. Backup behaviour

### From a saved change to Drive

A saved change to a small text file should reach Drive within 10 seconds on a working connection (proposed target).

1. The watcher reports a change.
2. The app waits until the file has been quiet for 2 seconds, so it never uploads a half-written file.
3. It hashes the contents and stops if nothing really changed.
4. It encrypts the contents and writes them to a local upload queue.
5. It uploads the encrypted contents, then the record that points to them.
6. It marks the item as backed up.

The queue survives restarts and loss of connection. The app only sees changes that an editor has saved to disk.

### Catching missed changes

File watchers can miss events, and nothing is watched while the app is closed. The app therefore compares every protected item with its last known state at startup, after sleep, and once an hour.

- **Editors that save by replacing the file:** the app watches the parent folder, so a replaced file is still the same item.
- **Renames and moves inside a protected folder:** history follows the file when the contents match. Otherwise the app records a deletion and a new file.
- **Locked files:** the app retries with increasing delays and shows an error if the file stays locked.
- **Links to other folders:** not followed, to avoid loops and surprise uploads.

### Ignore rules

Ignore rules use `.gitignore` pattern syntax and are set per folder. New folders start with `node_modules/`, `.git/`, `*.tmp`, `~$*` and `Thumbs.db`. The rule editor lists which files a rule would skip before it is saved.

The app does not read a project’s own `.gitignore`. Those files often exclude `.env` and other secrets, which are exactly what this backup must keep.

### Versions

The app keeps 10 versions per file, counting the current one. Every change is uploaded, but saves within the same 10 minutes update one version. Without that grouping, an editor with autosave could replace all 10 versions in a few minutes and leave nothing useful to roll back to.

Restoring an old version creates a new current version, so a rollback can itself be undone.

### Deletions

Deleting a protected file marks it as deleted and starts a 90-day countdown. It stays restorable, with its versions, until the countdown ends. If the file reappears at the same path, the countdown is cancelled and its history continues.

If a protected folder or drive goes missing entirely, the app pauses that item and asks. It does not treat an unplugged drive as a mass deletion.

### Protection against mass damage

If more than 50 files and over 30% of an item’s files change or vanish within 5 minutes (proposed), the app pauses that item and asks. This limits damage from ransomware or a bad script, which could otherwise push good versions out of the history.

## 4. Sync mode and conflicts

|  | Backup | Sync |
| --- | --- | --- |
| Who uploads | One computer, the item’s owner | Every linked computer |
| Other computers | Can browse and restore | Receive changes automatically |
| Conflicts | None | Merge or keep both |
| If the owner is replaced | A new computer takes over ownership during restore | Not applicable |

When a second computer links to a synced item, its user chooses the local path. If files already exist there, the app compares them first and overwrites nothing without asking.

Other computers check Drive for changes every 15 seconds while running (proposed).

### How a conflict is detected

Each version records the version it was based on. If two computers create different versions from the same starting point, both are uploaded and the file has a conflict. Neither upload overwrites the other. Clock times are shown to the user but never decide which version wins.

### How a conflict is resolved

1. If both computers made the same change, the app closes the conflict itself.
2. For text, the app compares both versions with their common starting version.
3. Changes to different lines are merged automatically, and both originals stay in the history.
4. Changes to the same lines open a merge view showing this computer, the other computer and the result.
5. The user picks a side or edits the result. Saving it creates a version that closes the conflict everywhere.

Until the conflict is resolved, each computer keeps its own copy in place. The app never writes conflict markers into the real file, because they could break a config or `.env` file that is in use.

For other files, or when the starting version is no longer available, both copies are kept. The second is named like `budget (conflict from OFFICE-PC 2026-12-23).xlsx`.

A file edited on one computer and deleted on another is a conflict too. The edited version is kept and the user is asked.

## 5. Restore

### On a new or reformatted computer

1. Install the app and choose **Restore an existing one**.
2. Sign in to the same Google account. The app finds its folder.
3. Enter the password, or use the recovery key.
4. Browse the files by their original paths.
5. Choose one of the options below.

| Option | Result |
| --- | --- |
| Download | Saves the selected files to any folder |
| Quick restore, selected | Puts the selected files back at their original paths |
| Quick restore, everything | Puts every current file back at its original path |

Deleted files and older versions can be chosen individually. Quick restore leaves deleted files out unless they are selected.

### Rules for writing files

- If the Windows username or drive letter has changed, the app proposes a new location once per root. For example, `C:\Users\OldName` becomes `C:\Users\NewName`.
- If a different file already exists, the user chooses to replace it, keep both or skip. The choice can apply to all.
- Each file is decrypted and checked in a temporary location, then moved into place. A failed restore never leaves a damaged file.
- The final screen lists files restored, skipped and failed, with reasons.
- Automatic backup of restored items starts only after the restore finishes, so a half-restored folder is never recorded as a mass deletion.

### Without the app or Google sign-in

A small separate decryption tool works on files downloaded from the Drive website, with no Google sign-in. It accepts either of these:

- **One file:** find it by name in Drive, then download it and `vault.json`. The tool asks for the password or recovery key and saves the original file.
- **The whole folder:** download the backup folder. The tool shows the full file list, including older versions and deleted files.

Encrypted files keep their original name with `.enc` added, such as `notes.txt.enc`. They cannot be read in Drive itself. A plain `README.txt` in the folder explains the steps and links to the tool.

The backup format will be documented publicly, so files can be recovered even if this project is abandoned.

## 6. Encryption and recovery

Google, or anyone who gets into the Drive account, must not be able to read file contents. They can see file names, folder names, approximate sizes and change times. This is a deliberate choice, so files are easy to find in Drive. The setup screen tells users not to put secrets in file or folder names.

The app’s change records stay encrypted, because they hold content hashes that could help someone guess a short secret.

### Keys

| Key | Purpose | Where it lives |
| --- | --- | --- |
| Vault key | Random 256-bit key from which all file encryption keys are derived | In Drive, only in locked form |
| Password key | Derived from the password with Argon2id; unlocks the vault key | Never stored |
| Recovery key | Random 256-bit key; also unlocks the vault key | Only with the user |

- Contents and records are encrypted with XChaCha20-Poly1305 from libsodium. Do not write custom cryptography.
- Each object is bound to its own ID and format version, so swapped or altered objects are rejected. The original path is also stored inside the encrypted part, and the app warns if it does not match the name in Drive.
- Argon2id starts at 256 MB of memory and 3 passes (proposed). The settings and salt are stored with the vault.
- Passwords need at least 12 characters, and the app encourages a passphrase. An attacker who copies the vault can guess offline without limit.

### Recovery key

The recovery key is offered as a file and as a printable page. It is never emailed or uploaded. The app warns if the user saves it inside a protected folder, where it would be locked in the vault it is meant to open.

Losing both the password and the recovery key makes the backup permanently unreadable. While any computer is still unlocked, its user can set a new password and create a new recovery key.

> **The Google password needs its own way back in.** If it exists only inside this backup, a dead laptop locks the owner out of both. Keep the Google password, its two-step backup codes and the recovery key somewhere outside the backup.

### Changing a password

A normal password change re-locks the vault key and does not re-upload files. If the old password may have leaked, the user must choose **Replace vault key**, which re-encrypts and re-uploads everything. An attacker may already hold a copy of the old locked key.

### On the computer

With “remember password” on, the app stores the vault key, not the password, using Electron’s `safeStorage`. On Windows this [protects against other Windows users but not other programs running as the same user](https://electronjs.org/docs/latest/api/safe-storage). The original files are unencrypted on disk, so malware on the computer is outside what this app can defend against. BitLocker or device encryption is recommended for a stolen laptop.

Keys, file contents and full paths never appear in logs or crash reports.

## 7. Google Drive

### Access

The app requests only the `drive.file` permission, which covers files the app creates or the user opens with it. Google classes it as [non-sensitive, needing only basic verification](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Full Drive access is a restricted permission with heavier review.

Sign-in uses the system browser, a local `127.0.0.1` redirect and PKCE. The refresh token is stored with `safeStorage`.

### Two setup traps for an open source app

**Test mode expires every 7 days.** While the Google project is marked Testing, [each authorisation and its refresh token expire after seven days](https://support.google.com/cloud/answer/15549945). Backups would stop weekly. The project must be published as In production before real use.

**File access belongs to the Google project that created the files.** If someone builds the app with their own Google project and later loses it, a copy using another project will not see the backup. The plan is therefore:

- Official releases all use one project, owned by the maintainer.
- People who build it themselves can supply their own client ID, with a warning about this risk.
- The recovery file records which client ID was used, but no Google password or token.
- The separate decryption tool remains the fallback, since it needs no Google project.

The owner must confirm this with two real projects before public release, because restore depends on it. It does not hold up the build.

### Storage layout

```
ElfSync/
  README.txt            plain text recovery instructions
  vault.json            format version, salt, locked vault keys
  files/                current version of every file
    OFFICE-PC/C/Users/Name/Documents/notes.txt.enc
    Synced/<item name>/config.txt.enc
  history/              older versions, same folders
    OFFICE-PC/C/Users/Name/Documents/notes.txt.2026-12-23_1304.enc
  deleted/              deleted files, kept for 90 days
  records/<device-id>/  encrypted change records, one set per computer
  snapshots/            encrypted full index, for fast restore
```

- Encrypted files are never edited after upload. A new version is a new Drive file; once its record is saved, the previous one is moved to history. The app tracks files by Drive ID, so an interrupted move is repaired on the next run and a rename in Drive does not break restore.
- Each computer writes only its own records. This avoids two computers overwriting a shared index, since Drive offers no transaction across files.
- The app keeps its own 10 versions and does not depend on Drive’s revision history.
- Contents upload before the record that names them. An interrupted upload leaves an unused object, never a broken record.
- Unused objects are removed only after 7 days (proposed), so cleanup cannot race another computer’s upload.
- When a password changes, the old `vault.json` is permanently deleted and replaced, not updated, so Drive does not keep the old locked key as a revision.

### Limits

When Drive is full, uploads stop, the queue is kept and the user is told. The app never deletes history early to make room. Rate-limit and server errors are retried with increasing, randomised delays.

## 8. Architecture and data model

The backup engine is a plain TypeScript package with no Electron code in it. The desktop app and the separate decryption tool both use it, so there is one implementation of the format.

| Component | Responsibility | Proposed library |
| --- | --- | --- |
| Watcher | File events and full comparisons | `chokidar` |
| Ignore rules | `.gitignore` pattern matching | `ignore` |
| Vault | Keys, encryption, format versions | `libsodium-wrappers-sumo` |
| Local state | Items, versions, upload queue | `better-sqlite3` |
| Sync engine | Versions, conflicts, retention | Own code |
| Text merge | Three-way line merge | `node-diff3` |
| Storage | Upload, download, list, delete | Google Drive API v3 |
| Interface | Windows and tray | Electron, React |
| Packaging | Installer and updates | `electron-builder`, `electron-updater` |

### Storage destinations

Google Drive is one adapter behind a small storage interface (`put`, `get`, `list`, `move`, `delete`, `changes`). Version 1 ships only this adapter, but the rest of the app must not depend on it.

- Only the Drive adapter may contain Google code, sign-in, file IDs or error types. The engine sees its own IDs and a short list of common errors: offline, not authorised, full, rate-limited, not found.
- Each adapter states what it supports. Where a destination cannot move files or report changes, the adapter copies then deletes, or compares listings.
- Each vault records its destination type. The encrypted file format is the same everywhere, so a vault can be copied to another destination without re-encrypting it.
- The interface says “backup destination” in general settings and names Google Drive only where it matters, such as sign-in.
- One shared set of adapter tests runs against both the fake destination and Google Drive. Any future adapter must pass the same tests.

### Processes

- The engine runs in an Electron utility process, so hashing and encryption do not freeze the window.
- The main process owns the tray, sign-in and `safeStorage`.
- The window has context isolation and sandboxing on, and Node integration off. It reaches the engine only through a short list of checked messages, and never receives the vault key.

### Main records

| Record | Fields |
| --- | --- |
| Item | ID, type (file or folder), mode, owner device, ignore rules, local path per device |
| File | ID, item ID, relative path, state (active or deleted), deleted date |
| Version | ID, file ID, parent version IDs, object ID, content hash, size, modified time, device ID |
| Device | ID, name, last seen, latest record number |
| Upload job | ID, version ID, stage, attempts, next retry |

Item, file, version and device records are encrypted in Drive. The local database can be rebuilt from them, so losing it loses no backed-up data. Paths are stored as a root plus a relative path, which allows restore to a different username or operating system.

In Sync mode, a starting version needed for a merge is kept beyond the 10-version limit until every linked computer has moved past it. A computer unseen for 90 days no longer holds versions back; its next conflict keeps both copies instead (proposed).

### Updates

Releases are published on GitHub. The Windows installer should be code-signed, and updates are installed only if their signature is valid. Without signing, Windows SmartScreen will warn new users. An app that meets a newer backup format stops writing and asks for an update.

## 9. Failure handling and acceptance tests

| Failure | Required behaviour |
| --- | --- |
| No internet | Keep queueing; upload when the connection returns |
| Google access revoked or expired | Notify, keep queueing, offer sign-in |
| App or Windows crashes during upload | Resume from the queue with no lost change or duplicate version |
| Wrong password | Say so and write nothing |
| Damaged or altered object in Drive | Refuse to restore it and offer the previous version |
| Drive folder deleted or moved to trash | Stop, alert, and offer to recover it from trash or rebuild from local files |
| Local disk full | Pause and alert |

### Version 1 is done when

- [ ] A saved edit to a 100 KB text file is in Drive within 10 seconds.
- [ ] Edits made while the app is closed or offline are backed up when it returns.
- [ ] On a clean Windows machine, a full restore reproduces every file with an identical hash.
- [ ] The same restore works with only the recovery key.
- [ ] The decryption tool restores one file downloaded with vault.json, and a whole downloaded folder, with no Google sign-in.
- [ ] A search of everything stored in Drive finds no readable file content. Names and folders match the originals.
- [ ] Killing the app at every upload stage never leaves a broken or missing version.
- [ ] The 11th version removes the oldest one, and nothing else.
- [ ] A deleted file is restorable on day 89 and gone after day 90.
- [ ] Two offline computers editing different lines merge automatically; the same line opens the merge view.
- [ ] Unplugging a drive that holds a protected folder deletes nothing from the backup.
- [ ] Google access still works 8 days after sign-in.

The app should also offer a monthly restore check that downloads and decrypts a few random files (proposed). A backup that has never been restored is unproven.

## 10. Build order

Backup and restore come first and are useful alone. Sync comes last because it carries the most risk, but the version records support it from the start.

1. **Prove the foundations.** Google sign-in, `drive.file` storage, vault format, and one encrypted file uploaded and restored.
2. **Backup engine.** Watcher, queue, comparisons, versions, deletions and ignore rules.
3. **Restore.** Browse, download, quick restore, path mapping, recovery key and the decryption tool.
4. **Desktop app.** Setup, main window, tray, settings and notifications.
5. **First public release.** Installer, signing, updates, documentation and published Google project. Backup mode only.
6. **Sync mode.** Linked computers, automatic merge, merge view and conflict copies.

Do not rely on the app as the only copy of important files until the restore tests in section 9 pass.

### Later phases: do not build now

These are recorded so version 1 does not block them. Build only the storage interface in section 8, with no placeholder screens or unused code.

1. **More destinations.** The user’s own VPS over SFTP, and S3-compatible object storage. Each is a new adapter.
2. **Hosted service.** A paid ElfSync option for people who find their own setup too complex. They create an account, and ElfSync supplies the storage for a small regular fee. The self-managed version stays available.

The hosted service must keep the same promise: files are encrypted on the user’s computer, and ElfSync never receives the password, the recovery key or an unlocked vault key. File and folder names would be visible to ElfSync as the operator, so this choice needs a fresh decision before that phase. Accounts, billing, storage limits, support and data protection duties also need their own spec.

## 11. Defaults the owner may change

None of these should stop the build. Keep each one in a single place in the code so it is easy to change.

| Item | Build with |
| --- | --- |
| App and Drive folder name | `ElfSync`, chosen by the owner |
| File size limit | 10 MB by default; the user can raise it to 100 MB |
| Licence | AGPL-3.0-only, chosen by the owner. Add the full LICENSE text and copyright notice, show a source code link in the app, and use only dependencies with compatible licences |
| Code signing | Unsigned installer, with signing ready to switch on |
| Automatic updates | Built but switched off until releases are signed |

## 12. Build brief for Claude Code

Build the whole app from this document in one continuous run, without waiting for the owner. Sections 1 to 11 are the requirements. This section says how to work.

### Working rules

1. Read this whole document first. Then create `CLAUDE.md` with these rules and the main commands, and `PROGRESS.md` with every milestone and acceptance test.
2. Work through milestones 1 to 6 in order, including Sync mode. Skip only publishing and signing.
3. Do not stop to ask questions. Where the spec is silent, choose the option least likely to lose or expose data, and record it in `DECISIONS.md`.
4. Check current official documentation before using a library or Google API. If a proposed library is unsuitable, replace it and record why.
5. Write tests with each feature. Commit after every working step, and never commit credentials or tokens.
6. Never weaken, skip or delete a test to make it pass.
7. Use only generated test files in temporary folders. Never read, back up, move or delete the owner’s real files.
8. If something needs the owner, record it under “Needs owner” in `PROGRESS.md` and continue with everything else.
9. Never mark a test as passed unless it ran and passed in this build. Say plainly what was not tested.

### Testing without the owner

- Build a fake Drive that behaves like the storage interface and can simulate lost connections, rate limits, full storage, partial uploads and delayed listings. Most tests run against it.
- Simulate two computers as two app profiles with separate data folders and one shared fake Drive.
- Drive the real Electron window with Playwright for setup, backup, conflict and restore.
- Kill the engine process at each upload stage and check the result after restart.
- Compare hashes of original and restored folders, including empty files, long paths, non-English names and read-only files.
- Test encryption against published test vectors, and confirm that altered or swapped objects are rejected.
- Provide `npm run verify`, which runs type checks, linting, all tests against the fake Drive, and a Windows installer build. It must exit with an error if any part fails.
- Provide `npm run test:drive` for the real Google Drive. It uses `google-client.json` in the project root and its own test folder, and removes only what it created. If the file or sign-in is missing, record it under “Needs owner”.

### What only the owner can do

| Item | When |
| --- | --- |
| Create the Google project and `google-client.json` | Before the build, or later for the real Drive tests |
| Approve the Google sign-in in a browser | Once, for `npm run test:drive` |
| Repeat the access test with a second Google project | Before public release |
| Install and restore on a clean Windows machine | Before trusting real files to the app |
| Confirm Google access after 8 days | After the Google project is published |
| Buy signing and publish releases | Before public release |

### Finished means

- All six milestones are built, apart from publishing and signing.
- `npm run verify` passes from a fresh clone.
- Every test in section 9 is recorded in `PROGRESS.md` as passed, with the test that proves it, or as “Needs owner”, with the exact steps.
- `README.md` covers installation, Google setup, recovery and the known limits. `FORMAT.md` documents the backup format.
- A final review has compared the finished code with every section of this document, and gaps are fixed or listed.

### Starting instruction

Save this document as `SPEC.md` in an empty folder, start Claude Code there in auto mode, and paste:

```
/goal Build the app described in SPEC.md, following section 12. Done when all six milestones are built except publishing and signing, `npm run verify` has just been run and exits 0, and PROGRESS.md records every section 9 test as passed with evidence or as "Needs owner" with exact steps. Show the final verify output and the PROGRESS.md contents in the conversation.
```

## Sources

- [Google: Choose Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [Google: Manage App Audience](https://support.google.com/cloud/answer/15549945)
- [Electron: safeStorage](https://electronjs.org/docs/latest/api/safe-storage)
