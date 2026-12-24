# ElfSync build progress

Last updated: in progress (initial scaffold).

This file records every milestone and every acceptance test from SPEC section 9.
No test is marked **Passed** until it has run and passed in this build.

## Milestones

| # | Milestone | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Prove the foundations: Google sign-in, `drive.file` storage, vault format, one encrypted file uploaded and restored | In progress | — |
| 2 | Backup engine: watcher, queue, comparisons, versions, deletions and ignore rules | Not started | — |
| 3 | Restore: browse, download, quick restore, path mapping, recovery key and decryption tool | Not started | — |
| 4 | Desktop app: setup, main window, tray, settings and notifications | Not started | — |
| 5 | First public release foundation (publishing/signing skipped by brief): installer, updates switch, documentation, licence | Not started | — |
| 6 | Sync mode: linked computers, automatic merge, merge view and conflict copies | Not started | — |

## Section 9 acceptance tests

| Acceptance test | Status | Evidence / exact owner steps |
| --- | --- | --- |
| Saved edit to a 100 KB text file reaches Drive within 10 seconds | Not started | — |
| Edits made while the app is closed or offline are backed up when it returns | Not started | — |
| Full restore on a clean Windows machine reproduces every file with an identical hash | Not started | — |
| Restore works with only the recovery key | Not started | — |
| Decryption tool restores one file downloaded with `vault.json`, and a whole downloaded folder, with no Google sign-in | Not started | — |
| Searching everything stored in Drive finds no readable file content; names and folders match originals | Not started | — |
| Killing the app at every upload stage never leaves a broken or missing version | Not started | — |
| The 11th version removes the oldest one, and nothing else | Not started | — |
| A deleted file is restorable on day 89 and gone after day 90 | Not started | — |
| Two offline computers editing different lines merge automatically; the same line opens the merge view | Not started | — |
| Unplugging a drive that holds a protected folder deletes nothing from the backup | Not started | — |
| Google access still works 8 days after sign-in | Not started | — |

## Failure handling tests

| Failure | Status | Evidence |
| --- | --- | --- |
| No internet: keep queueing; upload when connection returns | Not started | — |
| Google access revoked or expired: notify, keep queueing, offer sign-in | Not started | — |
| App or Windows crashes during upload: resume from queue with no lost change or duplicate version | Not started | — |
| Wrong password: say so and write nothing | Not started | — |
| Damaged or altered object in Drive: refuse to restore and offer previous version | Not started | — |
| Drive folder deleted or moved to trash: stop, alert, offer recover from trash or rebuild from local files | Not started | — |
| Local disk full: pause and alert | Not started | — |

## Needs owner

Items that require the owner's Google project, browser approval or a separate clean Windows machine are recorded here with exact steps as they are identified.

## Final verify

Not run yet.
