# ElfSync contributor and agent guide

ElfSync is a Windows 10 Electron desktop app that watches chosen files and
folders, encrypts changes on the machine, and backs them up to the user's own
Google Drive folder. Read `SPEC.md` before changing behaviour. This file records
the working rules from SPEC section 12 and the commands used every day.

## Superpowers

This project vendors Superpowers skills in `.opencode/skills/` and registers
them in `opencode.jsonc`. Use the project-local skills:

- `test-driven-development` before implementing any feature or bug fix. Write
  the failing test first, watch it fail for the right reason, then implement.
- `systematic-debugging` for any bug, failing test or unexpected behaviour.
- `verification-before-completion` before claiming work is complete or passing.
- `brainstorming` and `writing-plans` when a change is not already fully
  specified by `SPEC.md`.

## Working rules

1. Read `SPEC.md` in full before changing the product. Record choices where the
   spec is silent in `DECISIONS.md`; choose the option least likely to lose or
   expose data.
2. Work through milestones 1 to 6 in order. Publishing, signing and public
   release are out of scope for this build.
3. Never stop to ask questions during a milestone build. Put anything only the
   owner can do under "Needs owner" in `PROGRESS.md` with exact steps.
4. Check current official documentation before adding a library or Google API.
   If a proposed library is unsuitable, replace it and record why in
   `DECISIONS.md`.
5. Write tests with every feature. Commit after every working step. Never commit
   credentials, tokens or `google-client.json`.
6. Never weaken, skip or delete a test to make it pass.
7. Use only generated test files in temporary folders. Never read, back up, move
   or delete the owner's real files.
8. Never mark a section 9 acceptance test as passed unless it ran and passed in
   this build. Say plainly what was not tested.
9. The engine in `lib/common/engine` contains no Electron code. Only the Drive
   adapter and OAuth helper contain Google-specific code. The renderer has no
   Node access; it talks to the main process through the checked preload API.

## Commands

| Command | Purpose |
| --- | --- |
| `npm install` | Install dependencies (Node 22+; Windows x64 for packaging) |
| `npm run typecheck` | TypeScript checks for engine, desktop, tests and scripts |
| `npm run lint` | ESLint over the repository |
| `npm test` | All unit and integration tests against the fake Drive |
| `npm run test:e2e` | Build and drive the real Electron window with Playwright |
| `npm run build` | Bundle main/preload/engine host and the React renderer |
| `npm run dist:win` | Build the unsigned Windows NSIS installer |
| `npm run test:drive` | Real Google Drive adapter test (needs `google-client.json` and browser sign-in) |
| `npm run verify` | Typecheck, lint, all fake-Drive tests, Electron E2E and Windows installer build |
| `npm start` | Launch the built Electron app |

## Layout

- `lib/browser/` — Electron main process, window manager, tray and balloon
  tips, safeStorage, OAuth and `api/` handlers.
- `lib/preload_realm/` — narrow contextBridge API and `api/`.
- `lib/common/` — shared API types (`api/`), errors, tray status and the plain
  TypeScript engine in `engine/` (no Electron code): vault, crypto, storage
  interface, fake Drive, Google Drive adapter/OAuth, watcher, ignore rules,
  state, sync/conflict logic, restore and offline decryption helpers.
- `lib/utility/` — engine utility-process host and `api/` RPC methods.
- `lib/renderer/` — React UI: `api/`, `views/` (screens) and `components/`
  namespaces (`brand`, `data-display`, `domain`, `feedback`, `forms`, `layout`,
  `navigation`) plus `hooks/`.
- `lib/decrypt-cli/` — standalone offline decryption tool.
- `spec/unit/`, `spec/contracts/`, `spec/drive/`, `spec/e2e/` — Vitest,
  storage-contract, real Google Drive and Playwright Electron tests.
- `script/` — build, verify, icon and real-Drive test scripts.

## Security rules

- Never log vault keys, recovery keys, file contents or full local paths.
- File contents are encrypted with libsodium XChaCha20-Poly1305; do not write
  custom cryptography. Records are encrypted as well.
- Passwords are at least 12 characters. A forgotten password is recovered only
  with the recovery key; no email reset exists.
- The renderer never receives the vault key or refresh token. The main process
  stores the remembered vault key and refresh token with `safeStorage`.
- Test hooks must be gated behind explicit test environment variables and must
  never expose real user data.
