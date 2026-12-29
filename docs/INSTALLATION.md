# Installing and building ElfSync from source

This guide builds ElfSync on Windows from source code. ElfSync is a desktop app built with Electron. Windows 10/11 x64 is the first supported platform, and Google Drive is the first backup destination available now. macOS, Linux and more backup destinations are planned.

To install ElfSync without building it, download the installer from the [latest release](https://github.com/aphoe/elfsync/releases/latest). Release installers and the ones you build from source are unsigned, and Windows SmartScreen may show a warning when you run it. Do not use ElfSync as the only copy of important files until the owner tests listed under **Needs owner** in [PROGRESS.md](../PROGRESS.md) have passed.

## 1. Requirements

- Windows 10 or Windows 11 x64. This build was verified on Windows 10 19045.
- Node.js 22 or newer and npm. Tested with Node 25.6.1 and npm 11.12.1.
- Git to clone the repository, or download the source archive from GitHub.
- Internet access during `npm install` and the first installer build, because Electron, electron-builder and NSIS artifacts are downloaded by npm and electron-builder.
- No Visual Studio build tools are needed. ElfSync uses no native addons.

Check your versions in PowerShell:

```powershell
node --version
npm --version
```

## 2. Get the source code

```powershell
git clone https://github.com/aphoe/elfsync.git
cd elfsync
```

If you do not use Git, download the ZIP from https://github.com/aphoe/elfsync and extract it, then open PowerShell in the extracted folder.

## 3. Install dependencies

```powershell
npm install
```

`npm ci` also works when you want the exact versions from `package-lock.json`.

## 4. Set up Google Drive for a self-built app

ElfSync needs a Google OAuth Desktop app client to connect to Google Drive. Official builds embed one client in the app so users only click **Connect Google Drive**. When you build from source, you are the builder and need your own client once.

1. In Google Cloud Console, create or choose a project and enable the **Google Drive API**.
2. Configure the OAuth consent screen as External and add only the scope `https://www.googleapis.com/auth/drive.file`.
3. Create an OAuth client of type **Desktop app** and download its JSON file.
4. Save the downloaded file as `google-client.json` in the repository root. It is gitignored; never commit it or share it in a public issue.
5. `npm run build` and `npm run dist:win` automatically embed this file into `dist-electron/google-client.json` inside the app.

If you skip this step, ElfSync still builds and runs, but Google Drive shows as unavailable because there is no OAuth client to use. While the Google Cloud project is in **Testing**, Google expires authorizations and refresh tokens after 7 days. Publish it as **In production** before relying on it for real backups.

Read [GOOGLE_SETUP.md](GOOGLE_SETUP.md) for the full steps, override environment variables, the project ownership trap and the real Google Drive test.

## 5. Build and run from source

```powershell
npm run build
npm start
```

Or run both in one command:

```powershell
npm run dev
```

`npm run build` bundles the main process, preload, engine utility process, React renderer and offline decryption CLI into:

- `dist-electron/`: Electron main, preload and engine host bundles.
- `dist-renderer/`: React UI build.
- `dist/decrypt-cli/elfsync-decrypt.cjs`: standalone offline decryption tool.

The first launch shows the ElfSync splash screen while the app starts, then opens the setup wizard.

## 6. First run in the app

These steps are written with Google Drive as the available destination today:

1. Choose **Start a new backup** or **Restore an existing one**.
2. Click **Connect Google Drive** and finish sign-in in the browser window that opens. ElfSync continues automatically when you return.
3. Keep the default `ElfSync` Drive folder, or use **Change** on the password step to pick another name.
4. Set an encryption password of at least 12 characters that includes a capital letter, a number and a symbol. The screen shows live rule checks and states that nobody can reset it.
5. Save the recovery key as a file, print it, or both. The key is displayed as 16 groups of 4 characters. Setup continues only after the last 6 characters are re-typed and the "I saved it" box is checked. Do not save the key inside a folder you will protect; the app warns if the chosen file is inside a protected folder.
6. Add the first file or folder. Folders include subfolders. New folders start with node_modules/, .git/, *.tmp, ~$* and Thumbs.db; the project's own .gitignore is never read so secrets such as .env are protected.

The main window has six areas: **Files**, **Item detail**, **Conflicts**, **Restore**, **Activity** and **Settings**. Closing the window hides ElfSync to the system tray; the tray icon shows idle, an animated ElfSync loader while backup or sync is running, paused or needs-attention, and its menu has Open, Pause, Resume, Back up now and Quit. Windows toast notifications are not shown; a single ElfSync balloon tip appears when a backup finishes.

ElfSync can also add **Back up this file/folder** to the Windows Explorer right-click menu with the ElfSync logo. Right-click a file or folder and choose **Back up this file with ElfSync** or **Back up this folder with ElfSync** to open ElfSync and protect it in Backup mode. The option is enabled by default and can be switched off with **Show "Back up this file/folder" in the Explorer context menu** under **Settings → Startup & tray**; disabling it removes the per-user registry entries.

## 7. Test the build

Run the full local verification:

```powershell
npm run verify
```

This runs TypeScript type checks, ESLint, all Unit and integration tests against the fake Drive, Electron E2E tests with Playwright, the unsigned Windows installer build, and a packaged app smoke launch. It stops and exits non-zero if any stage fails. Without `google-client.json`, the tests still use the fake Drive and pass; the app's real Google Drive connection remains unavailable.

Useful individual commands:

```powershell
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run test:drive
```

`npm run test:drive` needs `google-client.json` in the repository root and opens the system browser once for approval. Without the file, it prints the exact owner steps and exits with code 2. It creates and removes only uniquely named `ElfSync Test <id>` folders. See [GOOGLE_SETUP.md](GOOGLE_SETUP.md).

## 8. Build the Windows installer

```powershell
npm run dist:win
```

Artifacts are written to `release/`:

- `release/ElfSync-Setup-1.0.0.exe`: Windows x64 NSIS installer, unsigned and signing-ready.
- `release/win-unpacked/ElfSync.exe`: unpacked app for a quick launch.
- `release/win-unpacked/resources/decrypt-tool/elfsync-decrypt.cmd`: installed offline decryption tool.

The installer is unsigned because no code-signing certificate is included in the repository. Windows SmartScreen will warn new users until the builder configures `CSC_LINK` and `CSC_KEY_PASSWORD` for electron-builder. The app includes `electron-updater`, but update checks only run when the app is packaged and `ELS_ENABLE_UPDATES=1` is set; signed releases and a publishing provider are owner steps recorded in [PROGRESS.md](../PROGRESS.md).

## 9. Build with GitHub Actions

The workflow `.github/workflows/windows-build.yml` builds an installer on every push to `master`, which means a merge into `master` activates it. It does not run on tags or manually.

Before the first merge into `master`, add a **repository secret** in GitHub:

1. Open the repository on GitHub.
2. Go to **Settings → Secrets and variables → Actions → Secrets** (not Variables).
3. Click **New repository secret**.
4. Name it `GOOGLE_CLIENT_JSON` and paste the full contents of your `google-client.json`.
5. Leave the environment blank so it is a repository-level secret.

The workflow runs on `windows-latest` with Node 22, writes `google-client.json` from the secret, runs `npm run verify`, and uploads the installer and blockmap as the `ElfSync-Windows-<run number>` Actions artifact. If the secret is missing, the workflow fails clearly. It does not publish a GitHub Release.

## 10. Troubleshooting

- **Google Drive is unavailable in the app:** confirm `google-client.json` is in the repository root and rebuild with `npm run build`. A build without that file removes any stale embedded copy from `dist-electron`. Self-builder overrides are listed in [GOOGLE_SETUP.md](GOOGLE_SETUP.md).
- **Sign-in stops after 7 days:** the Google Cloud OAuth app is still in Testing mode. Publish it as In production. See [GOOGLE_SETUP.md](GOOGLE_SETUP.md).
- **A build made with another Google project cannot see the backup:** Google Drive file access belongs to the Google project that created the files. Use the same project or restore with the offline decryption tool. See the project ownership trap in [GOOGLE_SETUP.md](GOOGLE_SETUP.md).
- **Windows SmartScreen warns about the installer:** the installer is unsigned. Only run one that you built from this repository or downloaded from its [releases page](https://github.com/aphoe/elfsync/releases).
- **`npm run test:drive` exits with code 2:** `google-client.json` is missing or invalid. Follow [GOOGLE_SETUP.md](GOOGLE_SETUP.md).
- **Node or Electron install fails:** use Node 22 or newer and check internet access for the first install and Electron download.

## Next steps

- [GOOGLE_SETUP.md](GOOGLE_SETUP.md): Google Cloud, OAuth and real Drive test setup.
- [DEVELOPMENT.md](DEVELOPMENT.md): commands, tests, layout and architecture.
- [RECOVERY.md](RECOVERY.md): restoring files in the app or with the offline tool.
- [SECURITY_MODEL.md](SECURITY_MODEL.md): what is protected, what is visible and known limits.
