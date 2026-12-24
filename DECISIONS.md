# ElfSync implementation decisions

Decisions here cover places where `SPEC.md` is silent, or where a proposed
library was replaced after checking current official documentation. The guiding
rule is the option least likely to lose or expose data.

## D1 — Initial build target

- Scope: all six SPEC milestones except publishing and signing.
- Platform built and verified here: Windows 10 x64 (the host is Windows 10
  19045).
- Signing is left unconfigured; `electron-builder` is ready for certificate
  environment variables later.

## D2 — Local state store instead of `better-sqlite3`

- Status: proposed replacement, to be confirmed by the first state tests.
- Reason: the local database is explicitly rebuildable from encrypted Drive
  records (SPEC section 8). `better-sqlite3` is a native addon that would need
  ABI-matched rebuilds for Electron's Node and a C++ build toolchain on every
  fresh clone; this host has no `cl`/`msbuild` on PATH. A small, atomic,
  JSON-backed state store with an explicit upload queue and blob directory gives
  crash-safe persistence with no native build step. It remains internal to
  `packages/engine` and can be swapped for SQLite later without changing Drive
  records.
- Checked: `better-sqlite3` 13.2.0 requires Node >=22 and ships native bindings;
  Electron 38 uses its own Node ABI.

## D3 — Storage adapter boundary

- `StorageAdapter` exposes only opaque storage IDs and common error kinds
  (`offline`, `unauthorized`, `full`, `rate_limited`, `not_found`, `conflict`).
- Google OAuth, Drive REST calls, MIME types and Google error payloads live only
  in `storage/google-*.ts`.
- Google Drive does not report app-scoped changes with `drive.file`; the Google
  adapter therefore advertises `changes: false`, and the engine compares
  listing snapshots as SPEC section 8 permits.
- Each object's encrypted AAD binds the random ElfSync `objectId` and format
  version, not the Drive file ID. That lets the app survive Drive renames while
  still rejecting swapped or altered objects; the original path is encrypted
  inside the object and checked against the expected path on restore.

## D4 — Google docs checked

- Scope: `https://www.googleapis.com/auth/drive.file` only, per Google's
  "Choose Google Drive API scopes" guide (checked 2026-12-24).
- OAuth: system browser, loopback `127.0.0.1` redirect, PKCE S256, refresh
  token stored with Electron `safeStorage` as Google recommends.
- Electron `safeStorage`: current docs mark the synchronous API deprecated for
  Electron 46; implementation uses the asynchronous API where available with a
  synchronous fallback for older versions.

## D5 — Defaults live in one module

All tunable defaults from SPEC section 11 live in
`packages/engine/src/constants.ts` (app name, Drive folder, 10 MB file limit
raisable to 100 MB, 10 versions, 10-minute grouping, 90-day deletion retention,
2-second quiet period, 15-second sync poll, 5-minute mass-damage window,
hourly reconcile, 24-hour stale backup notification, updates off).
