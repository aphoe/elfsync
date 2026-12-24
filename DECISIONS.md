# ElfSync implementation decisions

Decisions here cover places where `SPEC.md` is silent, or where a proposed
library was replaced after checking current official documentation. The guiding
rule is the option least likely to lose or expose data.

## D1 — Build target and skipped scope

- Scope: all six SPEC milestones except publishing and signing, as required by
  section 12.
- Platform built and verified: Windows 10 x64 (host is Windows 10 19045).
- Electron 38.8.6 was chosen deliberately instead of a newer major so the app
  remains a Windows 10 target; it is bundled with its own Node and does not use
  the development Node ABI.
- `electron-builder` 26.18.0 builds an unsigned NSIS installer. Signing is
  ready to switch on through the standard `CSC_LINK` / `CSC_KEY_PASSWORD`
  environment variables; no certificate is committed. `electron-updater` is
  included but only invoked when packaged and `ELS_ENABLE_UPDATES=1` is set.

## D2 — Local state store instead of `better-sqlite3` (proposed library replaced)

- `better-sqlite3` 13.2.0 was checked: it is a native addon requiring Node >= 22
  and an ABI-matched rebuild for Electron's own Node. The build host has no
  Visual Studio C++ compiler on PATH, and a fresh-clone `npm run verify` should
  not need one.
- Replaced with `ProfileStore` in `packages/engine/src/state.ts`: atomic JSON
  state snapshots plus an encrypted blob directory for the persistent queue.
- Why this is safe: SPEC section 8 says the local database is rebuildable from
  encrypted Drive records, so losing it loses no backed-up data. Queue jobs and
  their encrypted blobs are persisted before every upload stage so offline or
  crashed changes are not lost.
- The store is internal to the engine; a SQLite implementation can replace it
  later without changing Drive records.

## D3 — Storage adapter boundary

- `StorageAdapter` exposes opaque storage IDs and common errors (`offline`,
  `unauthorized`, `full`, `rate_limited`, `not_found`, `conflict`, `invalid`,
  `unsupported`). Google OAuth, Drive REST calls, MIME types, Drive file IDs and
  Google error payloads exist only in `storage/google-*.ts`.
- Google Drive with `drive.file` cannot report app-scoped deltas reliably, so
  the Google adapter advertises `changes: false` and the engine compares
  listings as SPEC section 8 permits. The fake Drive exercises both the
  changes-enabled and listing-fallback modes.
- `ensureRoot`/`rootStatus`/`restoreRootFromTrash` were added to the interface
  so folder trash/missing recovery is generic rather than Drive-specific.
- `setRootName` is optional on the interface so the setup wizard's folder name
  confirmation can work with both adapters.
- For adapters that cannot move objects, `moveStorageObject` copies then deletes
  as the spec allows. Google and fake Drive both support move; engine upload
  layout relies on stable storage IDs.

## D4 — Current official docs checked

- Google Drive scopes guide
  (`https://developers.google.com/workspace/drive/api/guides/api-specific-auth`,
  checked 2026-12-24): use only `drive.file`; store refresh tokens in secure
  long-term storage.
- Google OAuth for desktop/installed apps
  (`https://developers.google.com/identity/protocols/oauth2/native-app`, checked
  2026-12-24): system browser, loopback `http://127.0.0.1:<port>` redirect,
  code challenge S256 PKCE, `access_type=offline`, refresh-token exchange and
  revocation.
- Electron `safeStorage` docs
  (`https://www.electronjs.org/docs/latest/api/safe-storage`, checked
  2026-12-24): sync API is deprecated for Electron 46; implementation prefers
  `isAsyncEncryptionAvailable`/`encryptStringAsync`/`decryptStringAsync` when
  present and falls back to the synchronous API available in Electron 38. On
  Windows both use DPAPI and protect against other Windows users, not other
  programs running as the same user.
- `node-diff3` 4.0.0 README/API checked: ESM module with `merge(a, o, b,
  {excludeFalseConflicts: true})`; lines are passed as arrays split with their
  line endings preserved so CRLF and trailing newlines survive.
- `libsodium-wrappers-sumo` 0.9.0 checked: default export with `ready` promise;
  provides Argon2id13 `crypto_pwhash`, XChaCha20-Poly1305 IETF AEAD and keyed
  BLAKE2b `crypto_generichash`. No custom cryptography was written.
- Chokidar 4.0.3 chosen (v4 stable API, `followSymlinks: false`, recursive
  folder watch; single-file items watch their parent directory to catch
  editors that save by replacing the file).

## D5 — Defaults in one module

All tunable defaults from SPEC section 11 live in
`packages/engine/src/constants.ts` (app/Drive folder `ElfSync`, 10 MB default
file limit raisable to 100 MB, 10 versions, 10-minute grouping, 90-day deletion
retention, 2-second quiet period, 15-second Sync poll, 5-minute mass-damage
window with >50 files and >30%, hourly reconcile, 24-hour stale notification,
updates off). The React Settings screen edits the persisted copies and the main
process applies startup/tray/safeStorage side effects.

## D6 — Vault document additions

- The encryption labels are `elfsync-object-key-v1:<objectId>` (keyed BLAKE2b)
  and `elfsync-object:v1:<objectId>` (AEAD AAD). File payloads also contain the
  storage path, content SHA-256, size and modified time, and decryption checks
  the expected path from the version record.
- `keyVerifier` was added as an optional sealed field in `vault.json` so a vault
  key remembered by safeStorage can be verified without storing or re-entering
  the password. Older vault documents without it still unlock.
- Password changes keep the existing recovery-key wrap because the vault key
  does not change. Replace vault key generates a fresh recovery key and
  re-encrypts/re-uploads all content objects, creates a new baseline record and
  snapshot under the new key, replaces `vault.json` (new file, then permanent
  delete of old), deletes old records/snapshots/content, and updates the
  remembered key through main.
- Recovery key format: 64 uppercase hex characters in 16 groups of 4. Setup
  compares the last 6 alphanumeric characters after stripping formatting.
- Argon2id defaults are 256 MiB and 3 passes. Tests inject lower work factors
  through engine options while default constants and vault parameter tests still
  assert the production values.
- Plaintext `README.txt` in the backup folder contains recovery steps, the
  no-sign-in tool instructions and the source link. It never contains keys or
  content.

## D7 — Version graph and 10-minute grouping

- Versions form a parent-linked DAG (`parentVersionIds`, `baseVersionId`), which
  supports Sync conflict detection and merges from the first backup.
- Every saved change is uploaded as a version. History/retention counts versions
  in 10-minute groups: saves less than 10 minutes after the first save in a
  group reuse its `versionGroupId`, so autosave cannot push out older groups.
  When more than 10 groups exist, the oldest group's versions and objects are
  removed and nothing else.
- Deletion is a tombstone head version with no content object; the latest
  content object moves to `deleted/`. The 90-day purge removes the file, all
  remaining versions and their objects. Reappearance before purge cancels the
  countdown by creating a new active version from the same history.
- Retention never removes current heads or common bases pinned by an open
  conflict.

## D8 — Sync conflict policy

- Conflict detection compares version ancestry, never wall-clock time.
- Deterministic actor: when a file has multiple active heads, the computer whose
  device ID sorts first among the head owners resolves automatically. That
  avoids two computers uploading duplicate identical/merge versions. Other
  computers wait for the next poll and then fast-forward.
- Identical content hashes close automatically with a resolution version.
- Text with an available text base uses three-way line merge; clean merges
  create a `merge` version with both heads as parents. Same-line conflicts open
  the merge view; the result starts from this computer's copy (never conflict
  marker text) and the user picks a side or edits the result.
- Non-text or missing-base conflicts keep both copies: deterministic version-ID
  order picks the original-name copy, and the other gets
  `name (conflict from DEVICE YYYY-MM-DD).ext` (UTC date from the losing
  version's display timestamp) and becomes a normal file record. Both computers
  converge on the same names and two contents.
- Edit-vs-delete is an open conflict; the edited copy is materialized and kept
  while the user chooses "Keep the edited file" or "Accept deletion".
- Unsent local edits are protected from remote fast-forward by checking whether
  the local bytes match a known version/head/parent; unknown bytes are never
  overwritten.
- Linking a Sync item on another computer compares existing files first. The
  default `ask` result modifies nothing; `overwrite`, `keep_both` (renames the
  local file to `name (local copy N).ext`) and `skip` (leaves existing differing
  files untouched for the next local edit/conflict) are explicit choices.

## D9 — Storage layout and crash safety

- Content objects are uploaded before the record naming them. Records are
  deterministic per device/record number; after a crash the engine lists the
  device record folder and adopts an already-uploaded record rather than
  writing a duplicate. Queue stages (`queued` → `content-uploaded` →
  `record-uploaded`) are persisted around every network call.
- New current objects are uploaded at the `files/` path; after the record is
  committed, previous heads move to `history/` (or `deleted/`). Interrupted
  moves are repaired on restart because stage `record-uploaded` re-applies
  idempotent ops and rearranges objects again.
- Snapshots are written on the first record and then every 10 records; restore
  rebuild loads the latest readable snapshot and replays all readable records.
- When encryption or hashing hits `ENOSPC`/`EDQUOT`, the engine sets
  `issues.diskFull`, pauses globally and emits a notification. Existing queue
  blobs remain. Resume clears the pause and retries.
- A missing local root or protected folder pauses that item without deleting
  anything. Reconcile-only repeated scans coalesce pending jobs for the same
  file so offline rescans do not create duplicate versions.
- Mass damage is measured on changes/deletions of already-protected files, not
  on the initial backup of a folder with many files. Resume after a mass-change
  pause suppresses the check for one review window so the reviewed batch can
  upload.

## D10 — Restore decisions

- A single-file item's root is its parent directory and its `relativePath` is
  the basename, which makes Drive paths match the spec example
  (`files/OFFICE-PC/C/Users/.../notes.txt.enc`) and lets conflict copies live
  beside the file.
- Download writes each selected file under the target folder at its item-relative
  path. Quick restore writes to the original root or mapped root plus relative
  path.
- If a different file already exists, `ask` computes every conflict before
  writing anything and returns `needsDecision`; the UI then applies replace,
  keep both (`name (restored copy N).ext`) or skip globally. Identical existing
  files are left untouched and reported as reused.
- Restore decrypts and verifies in a temporary file beside the destination,
  checks the SHA-256 again, and only then renames into place; replace uses a
  backup rename with rollback if the final rename fails.
- Old-version restore in Item detail writes the old content into the protected
  local path and then creates a new current version so the rollback can be
  undone. Quick restore sets a short mass-damage suppression window and resumes
  watching/scanning only after the whole restore completes.

## D11 — Desktop process and test hooks

- The engine runs in an Electron `utilityProcess` (`engine-host.cjs`). Main
  owns tray, notifications, dialogs, OAuth, safeStorage and auto-update switch.
  Renderer is sandboxed with context isolation on, Node integration off, a CSP
  meta tag and a narrow preload API. Main sanitizes vault-key fields before
  returning any engine result to renderer; the key never crosses into renderer.
- OAuth runs only in main. The utility-process Google adapter calls main over a
  small internal RPC for access tokens/forced refresh; tokens never enter the
  renderer or engine state files.
- Remembered vault key storage is checked against `keyVerifier`. Turning off
  Remember, or turning on Ask every time, clears the stored key file. On launch
  main attempts auto-unlock only when Remember is on and Ask is off.
- Windows notifications are sent only for engine notify events (conflicts, lost
  access, stale backup, full disk/destination, missing/trashed folder, mass
  change, locked file, restore check); routine uploads only add Activity rows.
- Setup wizard keeps the backup setup flow mounted across `createVault` until
  recovery acknowledgement and first-item steps complete, even though the
  snapshot is already unlocked. Restore wizard unlocks and enters the app on
  the Restore tab.
- Tests use explicit env-gated/option-gated hooks: `ELS_TEST_MODE=1` switches
  to the fake Drive and deterministic dialogs; `ELS_FAKE_DRIVE_DIR`,
  `ELS_PROFILE_DIR`, `ELS_USER_DATA`, `ELS_TEST_DIALOG_QUEUE`,
  `ELS_TEST_KDF_FAST`, `ELS_QUIET_MS`, `ELS_TEST_SPLASH_MS` support E2E. Engine test hooks
  (`onStage`, `beforeQueueWrite`, `beforeReadFile`) only exist when passed by
  tests. None expose real user data or weaken production checks.
- `npm run test:drive` exits 2 with "Needs owner" instructions when
  `google-client.json` is absent; it never pretends to pass. It uses a shared
  adapter contract (`tests/contracts/storage-contract.ts`) and removes only its
  own uniquely named test folders.

## D12 — Decryption tool packaging

- The offline tool is a plain Node CLI bundled to `dist/decrypt-cli/elfsync-decrypt.cjs`.
- In the Windows install, `packaging/elfsync-decrypt.cmd` invokes it with
  `ELECTRON_RUN_AS_NODE=1` through the installed `ElfSync.exe`, so users do not
  need a separate Node installation or Google sign-in. Source runs use `node
  dist/decrypt-cli/elfsync-decrypt.cjs`.

## D13 — Known gaps accepted for this build

- Real Google Drive contract/engine tests, the 8-day token check, the two-Google-
  project access check, a clean-Windows-machine install/restore run, and
  signing/publishing are owner actions recorded in `PROGRESS.md`.
- If setup is closed after the vault is created but before the recovery key is
  saved/confirmed, the key is not persisted anywhere (by design) and can be
  regenerated later from Settings → Replace vault key with the current password.
- The UI does not expose a manual "Lock now" button; locking on launch is
  controlled by Remember/Ask settings. The engine supports manual locking and
  has unit coverage through unlock flows.
- Large files are encrypted/decrypted in memory (up to the selected 100 MB
  ceiling); streaming is a possible future improvement.

## D14 — Startup splash screen

- SPEC is silent on a splash screen, so the desktop app shows a small frameless
  `440×320` splash window immediately on first launch and closes it right before
  revealing the main window. It is created only on the startup path, never when
  reopening from the tray or a second instance.
- The splash is a self-contained data-URL page with `default-src 'none'` CSP,
  no scripts, no preload, context isolation on and sandbox on. The logo is
  inlined from `assets/images/favicon.png`; brand text is HTML-escaped.
- To avoid a quick flash, the splash stays up for at least 4 seconds in production.
  A 20-second safety timer and main-window load-failure handler close it so a
  startup problem can never leave only the splash visible. Under
  `ELS_TEST_MODE=1`, `ELS_TEST_SPLASH_MS` controls the minimum duration for the
  E2E test; production ignores that variable.
- E2E and packaged smoke helpers wait for the `index.html` window rather than
  the first window, because the splash window loads before the main window.

## D15 — Simplified Google Drive connection

- Desktop builds embed one Google OAuth client so users never handle
  `google-client.json`. `scripts/build-main.mjs` copies the gitignored
  project-root `google-client.json` into `dist-electron/google-client.json`
  (packaged inside the app); when the root file is absent it removes any stale
  embedded copy so an installer cannot ship outdated credentials silently.
  `electron-builder.yml` already includes `dist-electron/**/*`.
- Main resolves the client in this order: `ELS_GOOGLE_CLIENT_JSON`, user data
  `google-client.json`, embedded `dist-electron/google-client.json`,
  `resources\google-client.json`, working-folder `google-client.json`, next to
  the executable, then `ELS_GOOGLE_CLIENT_ID` as a bare client-ID fallback. A
  malformed override is skipped so the embedded client still works. Main records
  the resolved client ID on new vaults via `setupNewVault` and passes it to the
  Drive adapter.
- Owner release step: put the Google Cloud Desktop OAuth client JSON at the
  project root before running `npm run dist:win`. That file is never committed;
  `npm run verify` uses the fake Drive and still passes without it.
- Setup UX: browser sign-in advances automatically — backup goes straight to the
  password step; restore goes straight to finding the vault and the unlock step
  (with retry on failure). The folder step is optional and opens from the
  password step's **Change** link; the default folder is `ElfSync`. UI copy
  avoids `google-client.json`, `OAuth`, `drive.file` and "default browser"
  jargon. Settings has a real **Connect Google Drive** button when signed out
  and connected; unavailable builds show a plain message instead of setup
  instructions.
- Tests: `tests/unit/google-config.test.ts` covers candidate order, malformed
  override fallback, env fallback, vault client-ID attachment and build
  embedding/removal. Playwright E2E covers one-click backup/restore advance,
  optional folder change, plain copy and Settings reconnect.

## D16 — Polish: branding, password strength, progress and radii

- The public source link is `https://github.com/aphoe/elfsync` (`SOURCE_URL`
  and `package.json`), used in the UI, docs, README backup instructions and
  decryption CLI output.
- The browser tab after Google sign-in shows a self-contained centred result
  page using the app palette and `Segoe UI Variable` / `Segoe UI` typography.
  Success, cancelled and error outcomes share the same page builder; brand
  text is HTML-escaped and the page has no external resources.
- Password rules are shared in `packages/engine/src/password-rules.ts` and
  enforced by both engine `validatePassphrase` and the setup/settings UI:
  minimum 12 characters, one capital letter, one number and one symbol
  (spaces are not symbols). The setup password step lists live check
  components, and confirmation mismatch validation becomes active after the
  password field loses focus. Existing vaults still unlock with their old
  passwords because rules apply only when creating or changing a password.
- Engine snapshots now include `processingFiles` for queued upload jobs with
  file path, stage (`queued`/`uploaded`/`saving`), approximate progress
  (`0.15`/`0.65`/`0.9`), waiting-for-connection and deletion flags. Setup's
  add step, Files and Item detail show named per-file progress bars; the list
  is capped at 30 entries while `queueCount` keeps the full count. A test-only
  `FakeDriveOptions.putDelayMs` (enabled in E2E through
  `ELS_TEST_MODE=1` + `ELS_TEST_PUT_DELAY_MS`) makes progress deterministic
  to observe without affecting production.
- UI border radii are tightened globally to 2–5px: radius tokens are 4/5px,
  cards 5px, controls 3–4px, pills 4px; circular dots/avatars/toggle thumbs
  remain circles. Splash, printed recovery key and OAuth result page follow
  the same tighter rounding.
- Settings has an **Open About ElfSync** button that opens a modal showing the
  brand mark, tagline, description, version, AGPL-3.0-only license and the
  public GitHub source link (`github.com/aphoe/elfsync`). E2E checks the modal
  opens, shows version/license/link, and closes.
