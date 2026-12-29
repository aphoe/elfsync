# ElfSync development guide

ElfSync is an encrypted file backup and sync desktop app built with Electron and TypeScript. Windows 10/11 x64 is the first supported platform, and Google Drive is the first backup destination. The engine is kept free of Electron code and talks to storage through an adapter interface so macOS, Linux and more backup destinations can be added later.

![ElfSync logo](../assets/images/logo.png)

For installation steps, see [INSTALLATION.md](INSTALLATION.md). For Google OAuth setup, see [GOOGLE_SETUP.md](GOOGLE_SETUP.md). For recovery and offline decryption, see [RECOVERY.md](RECOVERY.md). For the security model, see [SECURITY_MODEL.md](SECURITY_MODEL.md).

## What is included

- **Setup and restore wizard:** start a new encrypted backup or restore an existing one, with a one-click Google Drive connection (sign-in opens in the system browser and continues automatically), an optional Drive folder name (default `ElfSync`), password rules (12+ characters, a capital letter, a number and a symbol), live rule checks, confirmation mismatch validation, and a recovery key that must be saved and re-typed before setup continues.
- **Backup engine:** chokidar watcher, 2-second quiet period, SHA-256 duplicate suppression, persistent encrypted upload queue, startup/sleep/hourly reconciliation, atomic-save detection, ignore rules, locked-file retries, deletions with a 90-day countdown, mass-damage pause, 10-version retention grouped in 10-minute windows, 10 MB default file limit (raiseable to 100 MB), and restart-safe uploads.
- **Google Drive destination:** only the `drive.file` scope, PKCE loopback OAuth in the system browser, refresh token and remembered vault key protected with Electron `safeStorage`, and all Google API/REST code isolated in the Drive adapter.
- **Restore:** browse by original path including deleted files and older versions; download to any folder; quick restore selected or everything; per-root path mapping for changed usernames or drive letters; replace, keep both or skip existing files; decrypt and hash-check in a temporary file before moving into place; summary with skipped/failed reasons and previous-version fallback.
- **Standalone offline decryption tool:** restore one downloaded `.enc` file with `vault.json`, or a whole downloaded backup folder, with no Google sign-in.
- **Desktop app:** setup, Files, Item detail (preview, version history, rollback, mode, ignore rules, stop protecting), per-file progress bars while files are added or uploaded, Conflicts with side-by-side merge view, Restore, Activity, Settings with an About ElfSync modal (version, license, source link), system tray with status icons and menu, an animated ElfSync loader icon while backup or sync is running, a single ElfSync tray balloon when a backup finishes (no Windows toast notifications), optional **Back up this file/folder** Windows Explorer context-menu integration with the ElfSync logo and a Settings toggle, start with Windows, remembered password or ask every time, and a built-but-disabled updater switch.
- **Sync mode:** two or more computers linked to the same synced item, automatic merge of different-line text edits, merge view for same-line edits, identical-change auto-close, keep-both conflict copies for binary or missing-base conflicts, edit-vs-delete conflicts, and conflict detection based on version ancestry, never clocks.
- **Shared storage adapter boundary:** `lib/common/engine/storage/types.ts` defines the storage interface; the fake Drive and Google Drive adapters both pass the contract tests in `spec/contracts/storage-contract.ts`. Any future destination adds one adapter and passes the same contract.

The full backup format is documented in [FORMAT.md](../FORMAT.md). Implementation choices where the spec was silent are in [DECISIONS.md](../DECISIONS.md). Test, milestone and owner evidence is in [PROGRESS.md](../PROGRESS.md). The product requirements are in [SPEC.md](../SPEC.md).

## Superpowers skills in this project

Superpowers is vendored into the repository so every contributor and agent uses the same workflow without a global install:

- `.opencode/skills/` contains Superpowers v7.0.1 skills (MIT licence in `.opencode/skills/SUPERPOWERS-LICENSE.txt`).
- `opencode.jsonc` registers `.opencode/skills` and loads `CLAUDE.md` as project instructions.
- `.opencode/SUPERPOWERS.md` records the source and how to use the skills.
- `CLAUDE.md` requires `test-driven-development`, `systematic-debugging` and `verification-before-completion` for changes in this repository.

This build was developed with those project-local skills: failing tests were written before engine features, bugs were traced to their cause, and `verification-before-completion` is applied before claiming `npm run verify` passes.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies (Node 22+; Windows x64 for packaging) |
| `npm run typecheck` | TypeScript strict checks over the engine, desktop, tests and scripts |
| `npm run lint` | ESLint over the repository |
| `npm test` / `npm run test:unit` | All Vitest unit and integration tests against the fake Drive |
| `npm run test:e2e` | Builds and drives the real Electron window with Playwright |
| `npm run test:drive` | Real Google Drive adapter tests; needs `google-client.json` and browser approval |
| `npm run build` | Bundles main, preload, engine host, renderer and decryption CLI |
| `npm run dist:win` | Builds the unsigned Windows x64 NSIS installer |
| `npm run verify` | Typecheck, lint, all fake-Drive tests, Electron E2E, installer build and packaged smoke launch |
| `npm start` | Launches the built Electron app |

`npm run verify` stops and exits non-zero if any stage fails. `npm run test:drive` is deliberately not part of `verify` because it needs the owner's Google Cloud project and browser approval; when `google-client.json` is missing it prints exact owner steps in `script/test-drive.ts` and exits with code 2, never falsely passing.

## Project layout

```text
lib/common/engine/          plain TypeScript engine (no Electron)
  crypto.ts vault.ts objects.ts records.ts ignore.ts merge.ts watcher.ts
  state.ts engine.ts paths.ts decrypt.ts password-rules.ts constants.ts types.ts
  storage/types.ts fake-drive.ts google-oauth.ts google-drive.ts
lib/common/api/             shared API types used by main, preload, utility and renderer
lib/decrypt-cli/            offline decryption CLI
lib/browser/                Electron main process, tray and balloon tips, OAuth, safeStorage,
  api/                      engine bridge, window manager, splash and main-process API handlers
lib/preload_realm/          narrow contextBridge preload API and api/ implementation
lib/utility/                engine utility-process host and api/ RPC methods
lib/common/                 shared API types, errors and tray-status logic
lib/renderer/               React + Vite UI (colours #1C7573, #70DDCD, #EFF9F8, #112F36)
  api/                      checked window.elfsync bridge
  views/                    screen-level views (setup, lock, files, detail, restore, activity, settings)
  components/               reusable components grouped by namespace:
    brand/ data-display/ domain/ feedback/ forms/ layout/ navigation/
  hooks/                    shared renderer hooks such as toasts
spec/unit/                  Vitest unit and integration tests against the fake Drive
spec/contracts/             shared storage adapter contract suite
spec/drive/                 real Google Drive test suite (owner credentials)
spec/e2e/                   Playwright Electron tests
spec/helpers/               engine test harness and crash worker
script/                     build, embed-google-client, verify, test-drive, icon and
                            packaged-smoke scripts
packaging/                  NSIS uninstall hooks and offline decryption wrapper
assets/images/              logo.png and favicon.png
build/                      app icons, tray status icons and ElfSync loader frames
docs/                       installation, Google setup, recovery, security and development docs
.opencode/skills/           vendored Superpowers skills
```

## Architecture at a glance

- The engine is a plain TypeScript package with no Electron code. The desktop app and the offline decryption tool both use it, so there is one implementation of the format.
- The engine runs in an Electron utility process, so hashing and encryption do not freeze the window. The main process owns the tray, notifications, dialogs, Google OAuth and `safeStorage`. The renderer has no Node access; it reaches the engine only through a short list of checked IPC messages and a narrow preload API.
- The renderer never receives the vault key or refresh token. Main sanitizes vault-key fields before returning engine results to the renderer.
- The Google adapter advertises `changes: false` because `drive.file` does not reliably report app-scoped deltas, so the engine compares listings as the spec permits. The fake Drive exercises both changes-enabled and listing-fallback modes.
- Records are deterministic per device and record number; queue stages and encrypted queue blobs are persisted around every network call. Local state is rebuildable from encrypted records and snapshots, so losing the local database loses no backed-up data.
- `lib/common/engine/constants.ts` holds the owner-tunable defaults: 10 MB default file limit with a 100 MB ceiling, 10 versions grouped in 10-minute windows, 90-day deletion retention, 2-second quiet period, 15-second Sync poll, 5-minute mass-damage window with more than 50 files and over 30%, hourly reconcile, 24-hour stale notification, and updates off.

## Build outputs

`npm run build` bundles the main process, preload, engine utility process, React renderer and offline decryption CLI into `dist-electron/`, `dist-renderer/` and `dist/decrypt-cli/`.

`npm run build:main` runs `script/build-main.mjs`, which also embeds `google-client.json` from the repository root into `dist-electron/google-client.json` when present. If the root file is absent, it removes any stale copy. See [GOOGLE_SETUP.md](GOOGLE_SETUP.md).

`npm run dist:win` builds the unsigned Windows x64 NSIS installer with electron-builder. Artifacts are written to `release/`:

- `release/ElfSync-Setup-1.0.0.exe`: NSIS installer (unsigned; signing-ready with `CSC_LINK` / `CSC_KEY_PASSWORD`).
- `release/win-unpacked/ElfSync.exe`: unpacked app for a quick launch.
- `release/win-unpacked/resources/decrypt-tool/elfsync-decrypt.cmd`: installed offline decryption tool.

Publishing and signing are not done in this build. `electron-updater` is included but only invoked when packaged and `ELS_ENABLE_UPDATES=1` is set; signed updates need a certificate and publishing provider first. Owner steps are in [PROGRESS.md](../PROGRESS.md).

## GitHub Actions

The workflow at `.github/workflows/windows-build.yml` runs when changes land on `master` (for example when a pull request is merged) and can also be started from the Actions tab. It installs dependencies with Node 22, writes `google-client.json` from the repository secret `GOOGLE_CLIENT_JSON`, runs `npm run verify`, uploads the installer and blockmap as an Actions artifact, and automatically creates or updates the GitHub Release for the `package.json` version (`v1.0.1`, for example) without anyone pushing a tag manually. It needs `contents: write` workflow permission for the built-in `GITHUB_TOKEN`; bump `package.json` in the pull request when preparing a new release. See [GOOGLE_SETUP.md](GOOGLE_SETUP.md) for the secret steps.

## Tests and storage contract

- `spec/unit/` runs against the fake Drive and covers crypto vectors, vault format, backup behaviour, restore edge cases, crash safety, Sync conflicts, password rules, processing progress, Google client config, OAuth and the splash screen.
- `spec/contracts/storage-contract.ts` runs against both the fake Drive and Google Drive so any future adapter must pass the same contract.
- `spec/e2e/` drives the real Electron window with Playwright for setup, backup, restore, conflicts, settings, progress and About modal.
- `script/smoke-packaged.mjs` launches the packaged app during `npm run verify` and checks the brand and offline tool are present.
- `npm run test:drive` runs the real Google Drive contract and encrypted upload/restore test; it needs `google-client.json` and browser approval. See [GOOGLE_SETUP.md](GOOGLE_SETUP.md).
