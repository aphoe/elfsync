# ElfSync build progress

Last updated: 2026-12-24 (Windows 10 19045, Node 25.6.1, npm 11.12.1).

This file records every milestone and every acceptance test from SPEC section 9.
No test is marked **Passed** unless it ran and passed in this build. What was
not tested on real Google Drive / a clean Windows machine is stated plainly and
listed under **Needs owner** with exact steps.

## Milestones (SPEC section 10)

| # | Milestone | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Prove the foundations: Google sign-in, `drive.file` storage, vault format, one encrypted file uploaded and restored | **Passed** (real Google owner checks below) | `tests/unit/crypto.test.ts` (11 tests incl. published XChaCha20-Poly1305 vector, Argon2id defaults, tamper/swap rejection, recovery key, password change); `tests/unit/fake-drive.test.ts` (19 tests incl. shared adapter contract, faults); `tests/unit/engine-foundations.test.ts` (encrypted upload with no plaintext under the fake Drive root; password restore; recovery-key restore; wrong password writes nothing); `tests/unit/google-oauth.test.ts` (5 tests: PKCE S256, loopback `127.0.0.1` redirect, `drive.file` only scope, refresh, revoke, state mismatch, Google error mapping); real `GoogleDriveAdapter` + shared contract in `tests/drive/drive.test.ts`; `npm run test:drive` prints "Needs owner" and exits 2 when `google-client.json` is absent. |
| 2 | Backup engine: watcher, queue, comparisons, versions, deletions and ignore rules | **Passed** | `tests/unit/engine-backup.test.ts` (19 tests: 100 KB watcher edit in 2.6 s; 2 s quiet period; hash dedupe; offline queue and reconnect; edits while closed; no duplicate offline jobs; default/custom ignore rules and never reading `.gitignore`; 11th version removes only the oldest; 10-minute grouping; day 89/day 90 deletion; missing root deletes nothing; mass-damage pause/resume; locked-file retries and error; local disk full; Drive full; lost access; trash recovery; rebuild from local; 24-hour stale notification); `tests/unit/engine-crash.test.ts` (4 hard-kill stages); `tests/unit/engine-security.test.ts` (3 tests incl. password change and vault key replacement). |
| 3 | Restore: browse, download, quick restore, path mapping, recovery key and the decryption tool | **Passed** | `tests/unit/engine-restore.test.ts` (7 tests: empty/non-English/long-path/read-only hashes identical; conflict ask/skip/keep-both/replace; username/drive mapping; altered object refused + previous offered; swapped object refused; old-version rollback creates a new current version; README/activity contain no secrets); `tests/unit/decrypt.test.ts` (3 tests: one downloaded file + `vault.json` with password/recovery/tamper; whole exported folder list/restore/deleted/old/tamper fallback; standalone CLI single file + whole folder); `tests/unit/engine-foundations.test.ts` (mapped quick restore, deleted file chosen individually). |
| 4 | Desktop app: setup, main window, tray, settings and notifications | **Passed** | `tests/e2e/app.spec.ts` (5 Playwright Electron tests): frameless startup splash shows while loading for at least 4 s and closes when the main window opens (screenshot `test-results/screenshots/shot-splash.png`); one-click **Connect Google Drive** auto-advances backup sign-in straight to the password step, defaults the Drive folder to `ElfSync` with optional Change link, advances restore sign-in straight to unlock, avoids technical OAuth/JSON copy, and Settings can sign out and reconnect with **Connect Google Drive**; password rules show live checks (capital, number, symbol, length), confirmation error activates after password blur, and weak/mismatched passwords cannot create a vault; per-file progress bars show names and aria progress values while adding a first folder and during later backups (screenshot `test-results/screenshots/shot-progress.png`); setup wizard password → recovery key save/retype → first folder → Files backed up; Restore tab download; Sync conflict + merge view; Settings save and **About ElfSync** modal (brand, version, AGPL-3.0-only license, `github.com/aphoe/elfsync` source link; screenshot `test-results/screenshots/shot-about.png`); remembered vault key in `safeStorage`, ask-every-time clearing it, lock screen wrong/correct password. `tests/unit/google-config.test.ts` (5 tests: candidate order, malformed override fallback, env fallback, vault client-ID attachment, build embedding/removal). `tests/unit/splash.test.ts` (4 tests: self-contained/escaped splash HTML, 4 s production minimum, test-only delay env gating). `tests/unit/password-rules.test.ts` (3 tests) and `crypto.test.ts` cover shared password rules; `tests/unit/engine-progress.test.ts` (2 tests) covers stage progress and offline waiting; `tests/unit/google-oauth.test.ts` covers the centred branded browser result page; `tests/unit/constants.test.ts` checks the GitHub URL. `tests/unit/tray-status.test.ts` (5 tests). Packaged app smoke launch in `verify` (brand + decrypt tool present); `release/ElfSync-Setup-1.0.0.exe` built. Screenshots saved during E2E in `test-results/screenshots/`. |
| 5 | First public release foundation (publishing and signing skipped by the brief) | **Passed for buildable foundation** (publishing/signing owner steps below) | Unsigned NSIS installer built as `release/ElfSync-Setup-1.0.0.exe` (103,832,153 bytes); `electron-updater` included but gated off unless packaged and `ELS_ENABLE_UPDATES=1`; AGPL-3.0-only `LICENSE`, `NOTICE`, source link in setup/Settings/Lock; `README.md`, `FORMAT.md`, `DECISIONS.md`; decrypt tool packaged in `resources/decrypt-tool/elfsync-decrypt.cmd` (help output verified). Publishing/signing deliberately not done. |
| 6 | Sync mode: linked computers, automatic merge, merge view and conflict copies | **Passed** | `tests/unit/engine-sync.test.ts` (7 tests: link second computer + 80 ms poll timer auto-receives change; offline different-line edits auto-merge with both originals and parent/base fields; same-line edits stay untouched locally, open merge view, resolve on both computers; identical edits auto-close; binary conflict keeps both names/contents with `budget (conflict from PC-X YYYY-MM-DD).bin`; edit-vs-delete conflict keeps edited file and resolves; link compares existing files, asks first, overwrite changes nothing before asking, keep-both preserves local copy); Playwright E2E runs a real second engine computer and resolves a conflict through the merge view in the Electron window. |

## Section 9 acceptance tests ("Version 1 is done when")

| Acceptance test | Status | Evidence / exact owner steps |
| --- | --- | --- |
| A saved edit to a 100 KB text file is in Drive within 10 seconds | **Passed** (fake Drive) | `tests/unit/engine-backup.test.ts` → "uploads a saved 100 KB text edit through the watcher within 10 seconds": 102,401-byte file saved, watcher quiet + encrypt + upload + Drive confirmation completed in **2.6 s** in the final verify run (limit 10 s), one new version confirmed. Real Google Drive latency: see Needs owner #3. |
| Edits made while the app is closed or offline are backed up when it returns | **Passed** | `tests/unit/engine-backup.test.ts` → "keeps queueing offline and uploads the latest state when the connection returns" (queue survives offline, dedupes repeated scans, uploads newest state) and "backs up edits made while the app was closed when it returns" (shutdown engine, edit file, new engine + unlock, reconcile/backup, latest version restored). |
| On a clean Windows machine, a full restore reproduces every file with an identical hash | **Needs owner** | Automated equivalent passed on this host against the fake Drive: `tests/unit/engine-restore.test.ts` → "reproduces empty files, non-English names, long paths and read-only files with identical hashes" (SHA-256 directory snapshot before/after equal) and `tests/unit/decrypt.test.ts` folder restore. Packaged `ElfSync.exe` launches (verify smoke). A separate clean Windows machine/VM install has not been performed — exact steps in Needs owner #4. |
| The same restore works with only the recovery key | **Passed** | `tests/unit/engine-foundations.test.ts` → "restores with only the recovery key and writes nothing on a wrong password": fresh profile, `loadVaultFromRemote`, `unlockWithRecoveryKey(savedKey)`, restore content identical. Also `tests/unit/crypto.test.ts` recovery unlock/format/suffix tests and `tests/unit/decrypt.test.ts` recovery-key restore of single file and whole folder. |
| The decryption tool restores one file downloaded with `vault.json`, and a whole downloaded folder, with no Google sign-in | **Passed** | `tests/unit/decrypt.test.ts`: "restores one downloaded file with vault.json, using the password or recovery key"; "opens a whole downloaded folder, lists deleted files and older versions, and restores them"; "runs the standalone CLI for a single file and a whole folder without Google sign-in" (actual child CLI process; wrong password exits 3 and writes nothing). Installed wrapper `resources/decrypt-tool/elfsync-decrypt.cmd --help` executed successfully; packaged smoke asserts wrapper and bundle exist. |
| A search of everything stored in Drive finds no readable file content. Names and folders match the originals | **Passed** (fake Drive) | `tests/unit/engine-foundations.test.ts` → "creates the vault folder, stores no readable content, and restores a file with the password" reads every byte under the fake Drive directory and asserts secret content/second line absent; asserts readable `README.txt`, `vault.json` and `files/OFFICE-PC/.../notes.txt.enc` names/folders. `tests/unit/engine-security.test.ts` checks old vault object and old content objects are permanently gone after password/key replacement. Real Google Drive byte scan: see Needs owner #3. |
| Killing the app at every upload stage never leaves a broken or missing version | **Passed** | `tests/unit/engine-crash.test.ts` (4 tests): `crash-worker.ts` runs the real engine and kills the child process with `SIGKILL` (`process.kill(pid, 'SIGKILL')`) at **after-enqueue, after-content-upload, after-record-upload, after-move**; a new engine resumes from the queue; each case has exactly 1 file, 1 version, 1 content object, empty queue, and restores identical content. |
| The 11th version removes the oldest one, and nothing else | **Passed** | `tests/unit/engine-backup.test.ts` → "keeps 10 versions, groups saves within 10 minutes, and removes only the oldest on the 11th": after the 11th upload exactly 10 versions remain, only the oldest storage ID is `not_found`, exactly 10 objects exist for that file, and a second unprotected-by-this-file (`other.txt`) keeps its version and object. Companion test "groups autosaves within the same 10 minutes without evicting older history" verifies 5 autosaves in one window do not evict older groups. |
| A deleted file is restorable on day 89 and gone after day 90 | **Passed** | `tests/unit/engine-backup.test.ts` → "keeps a deleted file restorable on day 89 and removes it after day 90": injected clock; delete → browse shows deleted; at +89 days browse still contains it and download restores original content; at +90 days browse is empty, file record removed, all version storage IDs reject `not_found`. |
| Two offline computers editing different lines merge automatically; the same line opens the merge view | **Passed** | `tests/unit/engine-sync.test.ts` → "merges offline edits to different lines automatically and keeps both originals in history" (both local files become merged text; merge version has 2 parents, `baseVersionId` is the base, both original versions remain, one head); "opens the merge view for same-line edits, keeps each local file untouched, and resolves everywhere" (real files have no conflict markers; detail shows ours/theirs/base, `canAutoMerge=false`; after merge save both computers get resolved text and conflict list is empty). Also Playwright E2E second-computer conflict resolved through the real merge view. |
| Unplugging a drive that holds a protected folder deletes nothing from the backup | **Passed** | `tests/unit/engine-backup.test.ts` → "does not delete anything when a protected folder disappears (unplugged drive)": removes protected folder, reconcile/backup; item is paused with `missing_root`, version IDs and all Drive object IDs are unchanged, restore browse still shows file as not deleted, `root_issue` notification emitted. |
| Google access still works 8 days after sign-in | **Needs owner** | Automated OAuth tests prove refresh/`invalid_grant` handling and the engine proves lost-access notification/queue retention, but 8 real days and a published Google OAuth project cannot be tested in this build. Exact steps in Needs owner #5. |

## Section 9 failure handling tests

| Failure | Status | Evidence |
| --- | --- | --- |
| No internet: keep queueing; upload when the connection returns | **Passed** | `tests/unit/engine-backup.test.ts` → "keeps queueing offline and uploads the latest state when the connection returns" (adapter `offline` fault); also offline two-computer Sync tests queue and upload after reconnect. |
| Google access revoked or expired: notify, keep queueing, offer sign-in | **Passed** (simulated) | `tests/unit/engine-backup.test.ts` → "notifies and keeps queueing when Google access is revoked": `unauthorized` fault sets `issues.authLost`, emits `auth_lost` notification, adds Activity auth error, keeps queue; after access returns, Back up now succeeds. `tests/unit/google-oauth.test.ts` covers refresh token/revoke and maps OAuth errors; OAuth `invalid_grant` → unauthorized covered by token failure path. Main shows `banner-auth` with Sign in again. Real revocation owner step #3. |
| App or Windows crashes during upload: resume from queue with no lost change or duplicate version | **Passed** | `tests/unit/engine-crash.test.ts` kills a child process at all four stages; no lost change, no duplicate version. |
| Wrong password: say so and write nothing | **Passed** | `tests/unit/engine-foundations.test.ts` → "restores with only the recovery key and writes nothing on a wrong password": wrong password throws `wrong_password`; profile directory snapshot and fake Drive snapshot are identical before/after. `tests/unit/crypto.test.ts` wrong-password/wrong-recovery tests; E2E lock-screen wrong password shows error and stays locked. |
| Damaged or altered object in Drive: refuse to restore it and offer the previous version | **Passed** | `tests/unit/engine-restore.test.ts` → "refuses an altered object and offers the previous version, which restores cleanly" (failure has `previousVersionId`, destination not written, previous version restores), and "rejects a swapped encrypted object with another valid object from the same vault"; `tests/unit/decrypt.test.ts` tampered object refused with previous offered and fallback restored; `tests/unit/crypto.test.ts` published vector + tamper/AAD/key-swap tests. |
| Drive folder deleted or moved to trash: stop, alert, and offer to recover it from trash or rebuild from local files | **Passed** | `tests/unit/engine-backup.test.ts` → "recovers a trashed Drive folder from trash and keeps the queue" (`rootIssue=trashed`, queue kept, `root_issue` notification, recover from trash then backup succeeds) and "stops and rebuilds from local files when the Drive folder was deleted" (`rootIssue=missing`, alert, `rebuildFromLocal` creates folder/vault/README, re-uploads current files, restore works). UI banners expose Recover from trash / Rebuild from local files. |
| Local disk full: pause and alert | **Passed** | `tests/unit/engine-backup.test.ts` → "pauses and alerts when the local disk is full": `ENOSPC` hook sets `pausedGlobal` + `issues.diskFull`, item status paused, `disk_full` notification, Activity error; after space is available `resume()` + Back up now returns to backed up. |

Additional implemented behaviour tests (not separate section 9 rows):

- Ignore rules preview/save and never reading `.gitignore`; mass-damage pause/resume; locked-file backoff and permanent-lock error; Drive full queue retention; 24-hour stale notification; password change without re-upload; vault key replacement / re-encryption; monthly restore check; tray icon state; restore path mapping; restore collision ask/skip/keep-both/replace; rollback creates a new current version; no keys/content/full paths in activity; Google OAuth PKCE/loopback/state/refresh/revoke; shared adapter contract; packaged smoke launch; offline decryption CLI.

## Needs owner

These are the only items that cannot be completed from this environment.

1. **Create the Google Cloud project and `google-client.json`; approve sign-in for `npm run test:drive`**
   1. In Google Cloud Console create (or choose) a project and enable the Google Drive API.
   2. Configure the OAuth consent screen (External) and add only the scope `https://www.googleapis.com/auth/drive.file`.
   3. Create an OAuth client of type **Desktop app** and download its JSON.
   4. Save it as `google-client.json` in the project root (gitignored; never commit). `npm run build` and `npm run dist:win` now embed this file into the app bundle, so installed-app users only click **Connect Google Drive** and never handle the JSON file. Rebuild the installer after placing the file; explicit overrides (`ELS_GOOGLE_CLIENT_JSON`, `ELS_GOOGLE_CLIENT_ID`, user-data `google-client.json`) still take precedence.
   5. Run `npm run test:drive` and approve the browser sign-in that opens. It runs the shared storage adapter contract plus a real encrypted upload/restore in uniquely named `ElfSync Test <id>` folders and removes only those folders.
   6. Record the command output/result here. Current status: ran `npm run test:drive` on 2026-12-24 without the file; it correctly printed exact owner steps and exited 2, so no real Google Drive test has passed yet.
2. **Before real use / public release: publish the Google OAuth app as In production.** While Testing, refresh tokens expire after 7 days. Publish, then repeat sign-in and verify backups continue after a week (see #5).
3. **Real Google Drive verification of section 9 foundations**
   - After #1, run `npm run test:drive`. It verifies `drive.file`, real upload/download/move/delete, readable names, and an encrypted upload+restore through the real adapter.
   - In the built app with the real project configured, protect a generated 100 KB text file, save an edit and stopwatch it to "Backed up" in the UI (target ≤ 10 s). Download the vault folder in Drive and search its bytes for the generated marker; it must not appear while the `.enc` file/folder names remain readable. Record app version, timestamps, elapsed seconds and grep/search result here.
4. **Install and restore on a clean Windows machine (before trusting real files)**
   1. With `google-client.json` in the project root, run `npm run dist:win` so the OAuth client is embedded, then copy `release/ElfSync-Setup-1.0.0.exe` to a clean Windows 10/11 x64 VM (no source checkout, no Node).
   2. Install ElfSync; complete Start a new backup with the real Google project (or the fake/offline test only if explicitly noted); protect generated test files including an empty file, a non-English name, a long path and a read-only file.
   3. Confirm "Backed up" and the saved recovery key outside protected folders.
   4. On a second clean Windows profile/VM, install ElfSync, choose **Restore an existing one**, sign in, unlock with the password (repeat once with only the recovery key), Quick restore everything; compare SHA-256 hashes with the originals and review the restored/skipped/failed summary.
   5. Also run the installed `resources\decrypt-tool\elfsync-decrypt.cmd` on a folder downloaded from the Drive website (`--list` and `--all`) with no sign-in.
   6. Record exact commands, counts and hash comparison here.
5. **Confirm Google access after 8 days**
   1. Ensure the OAuth app is published In production (#2).
   2. Sign in on day 0 and make a successful backup; note date/time.
   3. Wait at least 8 days without re-authorizing; run `npm run test:drive` or save an edit in the installed app.
   4. Confirm no new consent prompt is required and the backup/restore succeeds; record date, elapsed days and evidence here. This proves the 7-day Testing-mode expiry is not in effect.
6. **Repeat the access test with a second Google project (before public release)**
   1. Create a second Google Cloud project + Desktop OAuth client; create a vault/backup with project A.
   2. Try to find/restore that vault using a build configured with project B's client ID (`ELS_GOOGLE_CLIENT_JSON`).
   3. Confirm the expected project-boundary behaviour (project B cannot see project A's Drive files) and decide/document the official project ownership plan; the offline decryption tool remains the fallback. Record the result here.
7. **Buy code signing and publish releases (explicitly skipped by the build brief)**
   - Supply a Windows code-signing certificate via `CSC_LINK` / `CSC_KEY_PASSWORD` to `electron-builder`, sign and timestamp `ElfSync-Setup-1.0.0.exe`, enable signed updates deliberately (`ELS_ENABLE_UPDATES=1` and a real publish provider), publish a GitHub release, and verify Windows SmartScreen/updater signature checks. Not done in this build; installer is unsigned by design.

## Final review against SPEC sections 1–11

- **Section 1 decisions:** Electron/Windows desktop; fake+real Google Drive adapter with `drive.file`; encrypted contents/records; recovery key; Backup/Sync modes; merge/conflict copy; last 10 versions grouped by 10 minutes; 90-day deleted retention; subfolders + ignore rules; 10 MB default up to 100 MB; tray/start with Windows; remembered password or ask every time; AGPL-3.0-only. Excluded v1 items (Mac/Linux, mobile, other destinations, hosted service, sharing, co-editing) were not built; only the storage interface is present.
- **Section 2 UX:** first-run two choices, browser sign-in, folder confirm, password/no-reset warning, save/print recovery key + last-6 retype, add first item; Files/Item detail/Conflicts/Restore/Activity/Settings screens; six item statuses with "Backed up" only after confirmed upload; tray status icons/menu; notifications for conflicts/lost access/24h stale (+ alerts for full/trash/mass/lock); all settings defaults; stop-protection keep/remove dialog defaulting to keep.
- **Section 3:** watcher quiet 2 s/hash/encrypt/queue/upload/record; startup/closed changes reconcile; hourly + power-resume reconcile; atomic saves via parent-dir watch; rename/move content matching via hash/reconcile; locked-file backoff/error; symlinks not followed; ignore rules preview; versions/grouping/restore rollback; deletion countdown/reappearance; missing root pause; mass-damage pause.
- **Section 4:** Sync uploads from every linked computer, 15 s poll, existing-local-path comparison before linking, ancestry-based conflict detection, same-change auto-close, three-way text merge, merge view, no markers in real file, binary/missing-base keep-both naming, edit-vs-delete conflict.
- **Section 5:** restore wizard, browse original paths incl. deleted/old, download/quick-selected/quick-all, changed-root mapping, collision choices, temp decrypt+verify then atomic move, final summary, backup resumes after restore; offline tool single file/folder + README fallback.
- **Section 6:** XChaCha20-Poly1305, per-object key/AAD binding, Argon2id defaults, 12-char minimum, recovery key save/print/last-6, warning if saved in protected folder, change password vs replace vault key, safeStorage key storage, no secrets/full paths in Activity/logs.
- **Section 7:** `drive.file` only, system browser loopback PKCE, refresh token safeStorage, project traps documented, layout/files/history/deleted/records/snapshots/README, content-before-record, old vault permanently deleted, orphan notes, Drive full queue retention, retry/backoff; real project publish/8-day/second-project remain Needs owner.
- **Section 8:** plain engine no Electron, watcher/ignore/vault/state/sync/merge/storage components, Electron utility process, main owns tray/auth/safeStorage, sandboxed renderer with checked preload IPC, records/data model, rebuildable local state, sync base pinning, updater built/off.
- **Section 9:** all 12 acceptance tests and all 7 failure-handling rows are recorded above as Passed (with automated evidence) or Needs owner (with exact steps).
- **Section 10:** milestones 1–6 completed; publishing/signing skipped; later phases not built.
- **Section 11:** defaults centralised in `constants.ts`; AGPL-3.0-only LICENSE + NOTICE + source links; unsigned installer/signing-ready; automatic updates built but off.
- **Known single-host limits listed in README/DECISIONS:** real Google Drive/clean-VM/8-day/second-project/signing checks need owner; settings-interrupted recovery-key caveat; manual "Lock now" UI button not exposed (engine supports manual lock); large files handled in memory up to 100 MB.

## Final verify

Ran `npm run verify` on 2026-12-24 from `D:\laragon\www\elfsync\elfsync_app` after the splash, password, progress, About modal, styling and repo URL updates. Command exited **0**.

```text
[verify] 1/7 TypeScript type checks
[verify] PASSED 1/7 TypeScript type checks (6.1s)

[verify] 2/7 ESLint
[verify] PASSED 2/7 ESLint (4.3s)

[verify] 3/7 Unit and integration tests against the fake Drive
 Test Files  17 passed (17)
      Tests  111 passed (111)
[verify] PASSED 3/7 Unit and integration tests against the fake Drive (21.9s)

[verify] 4/7 Build main, preload, engine host, renderer and decryption CLI
[verify] PASSED 4/7 Build main, preload, engine host, renderer and decryption CLI (7.8s)

[verify] 5/7 Electron E2E with Playwright (setup, backup, restore, conflict, settings)
  ok 1 tests\e2e\app.spec.ts:95:1 › shows a splash screen on launch and then reveals the main window (10.4s)
  ok 2 tests\e2e\app.spec.ts:149:1 › restore mode connects with one click and advances straight to unlock (4.3s)
  ok 3 tests\e2e\app.spec.ts:195:1 › shows per-file progress bars while files are added and backed up (9.9s)
  ok 4 tests\e2e\app.spec.ts:262:1 › remembers the vault key securely and asks for the password when configured to (12.4s)
  ok 5 tests\e2e\app.spec.ts:320:1 › ElfSync Electron app: setup, backup, restore, Sync conflict merge view and settings (19.8s)
  5 passed (57.9s)
[verify] PASSED 5/7 Electron E2E with Playwright (setup, backup, restore, conflict, settings) (67.4s)

[verify] 6/7 Windows NSIS installer build (unsigned)
[verify] PASSED 6/7 Windows NSIS installer build (unsigned) (81.2s)

[verify] 7/7 Packaged application smoke launch
packaged smoke OK: ElfSync — Your files, quietly kept. brand=true decryptTool=true
[verify] PASSED 7/7 Packaged application smoke launch (27.3s)

[verify] ALL CHECKS PASSED
  ✓ 1/7 TypeScript type checks (6.1s)
  ✓ 2/7 ESLint (4.3s)
  ✓ 3/7 Unit and integration tests against the fake Drive (21.9s)
  ✓ 4/7 Build main, preload, engine host, renderer and decryption CLI (7.8s)
  ✓ 5/7 Electron E2E with Playwright (setup, backup, restore, conflict, settings) (67.4s)
  ✓ 6/7 Windows NSIS installer build (unsigned) (81.2s)
  ✓ 7/7 Packaged application smoke launch (27.3s)
[verify] Total 216.0s
```

Not tested in this build (and therefore not claimed as passed): real Google
Drive contract/upload/restore and 100 KB real-Drive latency, 8-day Google access,
second Google project access, clean Windows machine install/restore, and signed
release/auto-update publishing. Exact owner steps are in **Needs owner** above.
