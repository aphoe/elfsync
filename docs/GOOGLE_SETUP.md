# Google Drive setup for ElfSync

This page covers Google Drive only. Other backup destinations planned for ElfSync will have their own setup documents.

## Access and scope

ElfSync asks for the non-sensitive `https://www.googleapis.com/auth/drive.file` scope only. The app can see and manage files and folders it creates or that you open with it. ElfSync cannot see the rest of your Google Drive.

Sign-in uses the system browser, a temporary `http://127.0.0.1:<port>` loopback listener, and PKCE S256. The refresh token is stored encrypted with Electron `safeStorage`. See Google's [Drive API scopes guide](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and [OAuth for native apps guide](https://developers.google.com/identity/protocols/oauth2/native-app).

## Google Cloud setup for the owner or a self-builder

A released ElfSync installer should include one Google OAuth client owned by the maintainer, so people who install the app only click **Connect Google Drive**. The owner or a self-builder completes these Google Cloud steps once per build identity:

1. Open Google Cloud Console and create or choose a project. Enable the **Google Drive API**.
2. Configure the OAuth consent screen as External. Add only the scope `https://www.googleapis.com/auth/drive.file`. While the app is in **Testing**, Google expires each authorization and refresh token after **7 days**. Publish the app as **In production** before relying on it for real backups.
3. Create an OAuth client of type **Desktop app** and download its JSON file.
4. Save the JSON as `google-client.json` in the repository root. The file is gitignored; never commit it.
5. Run `npm run build` or `npm run dist:win`. `script/build-main.mjs` calls `script/embed-google-client.mjs`, which copies the root `google-client.json` to `dist-electron/google-client.json` so the installer packages it inside the app. If the root file is absent, the build removes any stale copy in `dist-electron` and the app shows that Google Drive is unavailable.
6. Start ElfSync, choose **Start a new backup**, and click **Connect Google Drive**. The browser opens `accounts.google.com`; after approval it redirects to the temporary `127.0.0.1` listener. The code is exchanged with PKCE S256, the refresh token is stored with `safeStorage`, and the setup wizard continues automatically to the password step.
7. Keep the default `ElfSync` Drive folder, or use **Change** on the password step to choose another name. ElfSync creates the folder in Google Drive and stores everything inside it.

Installed-app users never handle `google-client.json`, a Google Cloud project, or a scope. Settings also has a **Connect Google Drive** button when the user is signed out.

### Overrides for self-builders

The embedded client is the default for packaged builds. Explicit overrides still work, and the first valid one wins:

1. `ELS_GOOGLE_CLIENT_JSON` points to a JSON file.
2. A `google-client.json` in the app data folder.
3. The embedded `dist-electron/google-client.json` (packaged inside the app).
4. `resources\google-client.json`.
5. `google-client.json` in the working folder.
6. `google-client.json` next to the executable.
7. `ELS_GOOGLE_CLIENT_ID` as a bare client-ID fallback.

A malformed override file is skipped so the embedded client still works. `vault.json` records the client ID used to create the vault, with no Google password or token.

### GitHub Actions secret

The build workflow at `.github/workflows/windows-build.yml` runs when changes land on `master` (including merged pull requests), calls `npm run verify`, and publishes the installer to the GitHub Releases page automatically. It expects a **repository secret** named `GOOGLE_CLIENT_JSON`:

1. Open the repository on GitHub.
2. Go to **Settings → Secrets and variables → Actions → Secrets** (not Variables).
3. Click **New repository secret**.
4. Name it `GOOGLE_CLIENT_JSON` and paste the full contents of `google-client.json`.
5. Leave the environment blank so it is a repository-level secret.

The workflow fails clearly if the secret is missing. With GitHub CLI:

```powershell
gh secret set GOOGLE_CLIENT_JSON --repo aphoe/elfsync < google-client.json
```

## Open-source setup trap

Google Drive file access belongs to the Google project that created the files. Official releases should all use one project owned by the maintainer. If you build ElfSync with your own Google project and later lose that project, a copy built with another project will not see your backup. The separate offline decryption tool remains the fallback because it needs no Google project. Before public release the owner must confirm this with two real projects. `vault.json` records the client ID used to create the vault, but no Google password or token.

## Real Google Drive tests

```powershell
npm run test:drive
```

With `google-client.json` in the repository root, this command opens the system browser once for approval, runs the shared storage adapter contract against a uniquely named `ElfSync Test <id>` folder, uploads and restores one encrypted file through the real Drive adapter, and deletes only the test folders it created. Without `google-client.json` it prints the exact owner steps in `script/test-drive.ts` and exits with code 2.

`npm run test:drive` is deliberately not part of `npm run verify`, which uses the fake Drive and works without Google credentials. `npm run verify` also stops and exits non-zero if any stage fails. The owner checks and current status are recorded in [PROGRESS.md](../PROGRESS.md).
