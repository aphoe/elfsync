# Simplify Google Drive Connection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bundle one Google OAuth client into desktop builds and make connecting Google Drive a one-click, plain-language flow.

**Architecture:** Main resolves an OAuth client from explicit overrides first, then a build-embedded `dist-electron/google-client.json` (copied from the gitignored project-root `google-client.json` by `build-main.mjs`), then legacy locations. The setup wizard advances automatically after browser sign-in, defaults the Drive folder to `ElfSync` with an optional Change link, and Settings exposes a real Connect Google Drive action. Owner-supplied Google Cloud credentials remain a release prerequisite.

**Tech Stack:** Electron main/preload, React renderer, esbuild build script, Vitest, Playwright Electron E2E.

**Spec:** This plan plus the user-approved option 1 and additions in conversation. `SPEC.md` remains the product source of truth.

## Global Constraints

- Never commit `google-client.json`, tokens or credentials.
- Renderer keeps no Node access; test hooks stay env-gated.
- Keep `drive.file` scope only; PKCE loopback OAuth stays in main.
- Write failing tests before production code; run full `npm run verify` before completion.

## Review Focus

- A build made without `google-client.json` must not silently keep a stale embedded credential.
- A malformed override file must fall back to the bundled client rather than leaving sign-in unusable.
- Restore-mode sign-in must still reach the unlock step automatically and show retry on failure.

## Task 1: Bundled Google client resolution and build embedding

**Files:**
- Create: `apps/desktop/src/main/google-config.ts`
- Create: `scripts/embed-google-client.mjs`
- Modify: `scripts/build-main.mjs`, `apps/desktop/src/main/main.ts`
- Test: `tests/unit/google-config.test.ts`

- [ ] Write failing unit tests for candidate priority, malformed fallback, env client ID fallback, `attachGoogleClientId`, and build embedding copy/removal.
- [ ] Implement resolver/build helper, wire `setupGoogleOAuth`, engine client ID recording, and build script.
- [ ] Run unit tests, typecheck and lint.

## Task 2: One-click plain-language setup and Settings connection

**Files:**
- Modify: `apps/desktop/src/renderer/components/SetupWizard.tsx`
- Modify: `apps/desktop/src/renderer/views/SettingsView.tsx`
- Modify: `apps/desktop/src/renderer/styles.css` (only small folder choice row)
- Modify: `apps/desktop/src/main/main.ts` (plain not-configured error)
- Test: `tests/e2e/app.spec.ts`

- [ ] Update E2E expectations first: Connect Google Drive button, no techy terms, auto-advance to password step, optional folder change, Settings sign out/reconnect.
- [ ] Run E2E to see failures.
- [ ] Implement wizard auto-advance, optional folder step, plain copy, Settings Connect Google Drive button.
- [ ] Run E2E.

## Task 3: Docs and verification

**Files:**
- Modify: `DECISIONS.md`, `PROGRESS.md`, `README.md`

- [ ] Record bundled-client behaviour and owner release step, update first-run docs.
- [ ] Commit, run `npm run verify`, update PROGRESS verify log.
