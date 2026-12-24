# ElfSync

**Your files, quietly kept.**

ElfSync is a Windows 10 desktop app built with Electron. It watches chosen files
and folders, encrypts every saved change on the computer, and copies it to a
folder the user controls in Google Drive within seconds. File and folder names
stay readable in Drive; file contents do not. After a crash, reinstall or lost
laptop, the owner installs ElfSync elsewhere, enters one password (or the saved
recovery key) and gets the files back.

![ElfSync logo](assets/images/logo.png)

## What is included

- **Setup and restore wizard** — start a new encrypted backup or restore an
  existing one, with a one-click Google Drive connection (sign-in opens in the
  system browser and continues automatically), an optional Drive folder name
  (default `ElfSync`), password rules, and a recovery key that must be saved
  and re-typed before setup continues.
- **Backup engine** — chokidar watcher, 2-second quiet period, SHA-256 duplicate
  suppression, persistent encrypted upload queue, startup/sleep/hourly
  reconciliation, atomic-save detection, ignore rules, locked-file retries,
  deletions with a 90-day countdown, mass-damage pause, 10-version retention
  grouped in 10-minute windows, 10 MB default file limit (raiseable to 100 MB),
  and restart-safe uploads.
- **Google Drive destination** — only `drive.file` scope, PKCE loopback OAuth
  in the system browser, refresh token and remembered vault key protected with
  Electron `safeStorage`, all Google API/REST code isolated in the Drive adapter.
- **Restore** — browse by original path including deleted files and older
  versions; download to any folder; quick restore selected or everything;
  per-root path mapping for changed usernames/drive letters; replace, keep both
  or skip existing files; decrypt and hash-check in a temporary file before
  moving into place; summary with skipped/failed reasons and previous-version
  fallback.
- **Standalone offline decryption tool** — restore one downloaded `.enc` file
  with `vault.json`, or a whole downloaded backup folder, with no Google sign-in.
- **Desktop app** — setup, Files, Item detail (preview, version history,
  rollback, mode, ignore rules, stop protecting), per-file progress bars while
  files are added or uploaded, Conflicts with side-by-side merge view, Restore,
  Activity, Settings with an About ElfSync modal (version, license, source
  link), system tray with status icons/menu, Windows notifications,
  start with Windows, remembered password or ask every time, and a
  built-but-disabled updater switch.
- **Sync mode** — two or more computers linked to the same synced item,
  automatic merge of different-line text edits, merge view for same-line edits,
  identical-change auto-close, keep-both conflict copies for binary/missing-base
  conflicts, edit-vs-delete conflicts, and conflict detection based on version
  ancestry (never clocks).

The full backup format is documented in [FORMAT.md](FORMAT.md). Implementation
choices where the spec was silent are in [DECISIONS.md](DECISIONS.md). Test and
milestone evidence is in [PROGRESS.md](PROGRESS.md).

## Superpowers skills in this project

Superpowers is vendored into the repository so every contributor and agent uses
the same workflow without a global install:

- `.opencode/skills/` contains Superpowers v7.0.1 skills (MIT licence in
  `.opencode/skills/SUPERPOWERS-LICENSE.txt`).
- `opencode.jsonc` registers `.opencode/skills` and loads `CLAUDE.md` as
  project instructions.
- `.opencode/SUPERPOWERS.md` records the source and how to use the skills.
- `CLAUDE.md` requires `test-driven-development`, `systematic-debugging` and
  `verification-before-completion` for changes in this repository.

This build was developed with those project-local skills: failing tests were
written before engine features, bugs were traced to their cause, and
`verification-before-completion` is applied before claiming `npm run verify`
passes.

## Requirements

- Windows 10 or Windows 11 x64 (built and verified on Windows 10 19045).
- Node.js 22 or newer and npm (tested with Node 25 / npm 11).
- Internet access during `npm install` and the first installer build (Electron,
  electron-builder and NSIS artifacts are downloaded by npm/electron-builder).
- No Visual Studio build tools are needed: the app uses no native addons.

## Installation and running from source

```powershell
npm install
npm run build
npm start
```

`npm run build` bundles the main process, preload, engine utility process,
React renderer and offline decryption CLI into `dist-electron/`,
`dist-renderer/` and `dist/decrypt-cli/`.

To build the unsigned Windows installer:

```powershell
npm run dist:win
```

Artifacts are written to `release/`:

- `release/ElfSync-Setup-1.0.0.exe` — NSIS installer (unsigned; signing-ready).
- `release/win-unpacked/ElfSync.exe` — unpacked app for a quick launch.
- `release/win-unpacked/resources/decrypt-tool/elfsync-decrypt.cmd` — installed
  offline decryption tool.

## Commands

| Command | What it does |
| --- | --- |
| `npm run typecheck` | TypeScript strict checks over engine, desktop, tests and scripts |
| `npm run lint` | ESLint over the repository |
| `npm test` / `npm run test:unit` | All Vitest unit/integration tests against the fake Drive |
| `npm run test:e2e` | Builds and drives the real Electron window with Playwright |
| `npm run test:drive` | Real Google Drive adapter tests; needs `google-client.json` and browser approval |
| `npm run build` | Bundles main, preload, engine host, renderer and decryption CLI |
| `npm run dist:win` | Builds the unsigned Windows x64 NSIS installer |
| `npm run verify` | Typecheck → lint → all fake-Drive tests → Electron E2E → installer build → packaged smoke launch |
| `npm start` | Launches the built Electron app |

`npm run verify` stops and exits non-zero if any stage fails. `npm run
test:drive` is deliberately not part of `verify` because it needs the owner's
Google Cloud project and browser approval; when `google-client.json` is missing
it prints exact owner steps and exits with code 2 (not run), never falsely
passing.

## Google setup (owner / self-builder)

ElfSync asks for the non-sensitive `https://www.googleapis.com/auth/drive.file`
scope only. The app can see and manage files and folders it creates; it never
gets access to the rest of the user's Drive.

1. Open Google Cloud Console and create (or choose) a project; enable the
   **Google Drive API**.
2. Configure the OAuth consent screen (External). Add only the scope
   `https://www.googleapis.com/auth/drive.file`. While the app is in **Testing**,
   each authorization and refresh token expires after **7 days**; publish the
   app as **In production** before relying on it for real backups.
3. Create an OAuth client of type **Desktop app** and download its JSON.
4. Save the JSON as `google-client.json` in the project root (it is gitignored;
   never commit it). `npm run build` and `npm run dist:win` embed it into
   `dist-electron/google-client.json`, which the installer packages inside the
   app. Users of the installed app only click **Connect Google Drive** — they
   never handle a JSON file, project, or scope. A build made without the root
   file removes any stale embedded copy and shows that Google Drive is
   unavailable. Explicit overrides still work for self-builders:
   `ELS_GOOGLE_CLIENT_JSON`, `ELS_GOOGLE_CLIENT_ID`, a `google-client.json` in
   the app data folder, `resources\`, the working folder or next to the
   executable (first valid override wins, then the embedded client).
5. Build and start ElfSync, choose **Start a new backup**, and click
   **Connect Google Drive**. The browser opens `accounts.google.com`; after
   approval it redirects to a temporary `http://127.0.0.1:<port>` listener in
   the app. The code is exchanged with PKCE S256, the refresh token is stored
   encrypted with Electron `safeStorage`, and the wizard continues automatically
   to the password step.
6. The Drive folder defaults to `ElfSync` and is no longer a separate required
   step. The password step shows the chosen folder with a **Change** link if a
   different name is wanted. ElfSync creates the folder in Google Drive and
   stores everything inside it.

**Open-source setup trap:** Google Drive file access belongs to the Google
project that created the files. Official releases should all use one project
owned by the maintainer. If you build ElfSync with your own Google project and
later lose that project, a copy built with another project will not see your
backup. The separate offline decryption tool remains the fallback because it
needs no Google project. Before public release the owner must confirm this with
two real projects. `vault.json` records the client ID used to create the vault
(no Google password or token).

### Real Google Drive tests

```powershell
npm run test:drive
```

With `google-client.json` present, this opens the system browser once for
approval, runs the shared storage-adapter contract against a uniquely named
`ElfSync Test <id>` folder, uploads and restores one encrypted file through the
real Drive adapter, and deletes only the test folders it created. Without
`google-client.json` it prints the exact owner steps and exits 2.

## First run

1. Choose **Start a new backup** or **Restore an existing one**.
2. Click **Connect Google Drive** and finish sign-in in the browser window that
   opens. ElfSync continues automatically when you return.
3. Keep the default `ElfSync` Drive folder, or use **Change** on the password
   step to pick another name.
4. Set an encryption password of at least 12 characters that includes a capital
   letter, a number and a symbol. The screen shows live rule checks and states
   that nobody can reset it.
5. Save the recovery key as a file, print it, or both. The key is displayed as
   16 groups of 4 characters. Setup continues only after the last 6 characters
   are re-typed and the "I saved it" box is checked. Do not save the key inside a
   folder you will protect; the app warns if the chosen file is inside a
   protected folder.
6. Add the first file or folder. Folders include subfolders. New folders start
   with `node_modules/`, `.git/`, `*.tmp`, `~$*` and `Thumbs.db`; the project's
   own `.gitignore` is never read so secrets such as `.env` are protected.

The main window has six areas: **Files**, **Item detail**, **Conflicts**,
**Restore**, **Activity** and **Settings**. Closing the window hides ElfSync to
the system tray; the tray icon shows idle, working, paused or needs-attention
and its menu has Open, Pause, Resume, Back up now and Quit.

## Recovery

### In the app

- **Forgotten password:** choose **Recovery key** on the unlock screen or the
  restore wizard's unlock step, then enter the saved 64-character key. There is
  no email reset.
- **Restore an existing backup on a new computer:** install ElfSync, choose
  **Restore an existing one**, sign in to the same Google account, let ElfSync
  find the folder and `vault.json`, then unlock with the password or recovery
  key. Browse files by original path (deleted files and older versions are
  included), choose **Download selected**, **Quick restore selected** or
  **Quick restore everything**, and review the final restored/skipped/failed
  summary.
- **Changed Windows username or drive letter:** quick restore proposes a new
  root for each original root; edit the mapping before restoring. Existing
  different files trigger a replace / keep both / skip choice that can apply to
  all conflicts in that restore.
- **Old version / rollback:** in Item detail, expand a file's version history
  and choose **Preview** or **Restore**. Restoring an old version writes a new
  current version, so the rollback can itself be undone.
- **Changed password:** Settings → Change password asks for the current
  password, re-locks the vault key with the new password and does not re-upload
  files; the recovery key stays valid.
- **Password may have leaked:** Settings → Replace vault key re-encrypts and
  re-uploads every content object, replaces records/snapshots/vault metadata and
  issues a new recovery key. Destroy the old recovery key afterwards.

### Without the app or Google sign-in

The offline tool is built from `packages/decrypt-cli` and uses the same format
implementation. Download the backup folder (or one `.enc` file plus
`vault.json`) from the Drive website and run:

```powershell
# One file
node dist/decrypt-cli/elfsync-decrypt.cjs --file notes.txt.enc --vault vault.json --output notes.txt

# Whole folder: list everything, including older versions and deleted files
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --list

# Restore current active files (deleted files are left out unless selected)
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --all --output .\restored

# Choose a deleted file or older version individually
node dist/decrypt-cli/elfsync-decrypt.cjs --folder .\ElfSync --file-id <fileId> --version <versionId> --output .\one-file.txt
```

In an installed build use
`release\win-unpacked\resources\decrypt-tool\elfsync-decrypt.cmd` instead of
`node dist\decrypt-cli\elfsync-decrypt.cjs`. The tool asks for a password or
recovery key if not supplied via `--password` / `--recovery-key` or
`ELFSYNC_PASSWORD` / `ELFSYNC_RECOVERY_KEY`. It refuses altered, swapped,
wrong-version or wrong-path objects and reports when a previous version is
available.

### Keep these outside the backup

Your encryption password and recovery key are the only ways in. Keep your
Google password, its two-step backup codes and the recovery key somewhere
outside the protected folders and outside Google Drive. A dead laptop that held
the only Google password and the only recovery key locks the owner out of both.
BitLocker or device encryption is recommended for a stolen laptop.

## Security model and known limits

- **What Google sees:** file and folder names, approximate sizes, change times,
  Drive object IDs and locked vault metadata. File contents and change records
  are encrypted. Do not put secrets in file or folder names.
- **What stays on the computer:** original files are unencrypted on disk; this
  app does not defend against malware running as the same Windows user. With
  Remember password on, Electron `safeStorage` (Windows DPAPI) stores the vault
  key, not the password; it protects against other Windows users but not other
  programs running as the same user.
- **No logs of secrets:** keys, recovery keys, file contents and full paths are
  never written to logs or crash reports. Activity shows relative paths and
  messages only. The renderer never receives the vault key or refresh token; it
  talks to the main process through a checked preload API. The renderer is
  sandboxed with context isolation on and Node integration off.
- **Platform:** Windows 10 x64 first; macOS/Linux builds, mobile apps,
  destinations other than Google Drive, hosted services, sharing and real-time
  co-editing are out of version 1.
- **Real Google Drive checks are owner steps:** automated tests use the fake
  Drive; real Drive latency, `drive.file` access with a published OAuth project,
  the 8-day token check and a second Google-project test require the owner's
  project and are listed as "Needs owner" in `PROGRESS.md`.
- **Signing and updates:** the installer is unsigned. Windows SmartScreen will
  warn new users until an owner-supplied certificate is configured
  (`CSC_LINK`/`CSC_KEY_PASSWORD` with electron-builder). `electron-updater` is
  built in but disabled (`ELS_ENABLE_UPDATES=1` switches it on only if releases
  are signed). Publishing and signing were explicitly skipped for this build.
- **Setup interruption:** if the app is closed after the vault is created but
  before the recovery key is saved and confirmed, the vault uses the password
  you set; the recovery key can be regenerated later from Settings → Replace
  vault key using the current password. Complete the recovery-key step before
  closing setup.
- **File sizes and types:** default limit 10 MB per file, raiseable to 100 MB;
  larger files are flagged in the item and Settings/Activity, never silently
  skipped. File contents up to the limit are fully loaded into memory while
  encrypting/decrypting.
- **Watcher scope:** ElfSync only sees changes that an editor saves to disk;
  links/symlinks are not followed; if a protected folder or drive goes missing
  the item pauses and nothing is deleted from the backup. More than 50 files and
  over 30% changed or vanishing within 5 minutes pauses the item for review.
- **Version grouping:** every save is uploaded, but saves within the same
  10-minute window count as one history entry; retention prunes the oldest
  window when more than 10 windows exist.
- **Sync conflict tie-breaks:** when two different edits conflict and automatic
  resolution is allowed, a deterministic version-ID order chooses which edit
  keeps the original name and which becomes a conflict copy; clocks are never
  used to decide a winner.
- **No warranty:** do not rely on ElfSync as the only copy of important files
  until the section 9 owner tests in `PROGRESS.md` (clean-machine restore, real
  Google Drive, 8-day access) have passed.

## Project layout

```text
packages/engine/src/          plain TypeScript engine (no Electron)
  crypto.ts vault.ts objects.ts records.ts ignore.ts merge.ts watcher.ts
  state.ts engine.ts paths.ts decrypt.ts constants.ts types.ts
  storage/types.ts fake-drive.ts google-oauth.ts google-drive.ts
packages/decrypt-cli/src/     offline decryption CLI
apps/desktop/src/main/        Electron main, engine utility-process host, preload
apps/desktop/src/renderer/    React + Vite UI (colours #1C7573, #70DDCD, #EFF9F8, #112F36)
apps/desktop/src/shared/      narrow shared API types and tray-status logic
tests/unit/                   Vitest tests against the fake Drive
tests/contracts/              shared storage adapter contract suite
tests/drive/                  real Google Drive test suite (owner credentials)
tests/e2e/                    Playwright Electron tests
scripts/                      build, verify, test-drive, icon and packaged-smoke scripts
assets/images/                logo.png and favicon.png
.opencode/skills/             vendored Superpowers skills
```

## Licence

ElfSync is free software under the **GNU Affero General Public License v3.0
only** (`AGPL-3.0-only`). The full licence text is in [LICENSE](LICENSE); the
copyright and source notice is in [NOTICE](NOTICE). The source code link is
shown in the app (setup brand panel, Settings and Lock/About cards).

Third-party runtime dependencies use compatible licences (MIT/ISC/BSD-style;
see `package-lock.json` and each package's licence). Superpowers workflow skills
are vendored under the MIT licence; see
`.opencode/skills/SUPERPOWERS-LICENSE.txt`.
