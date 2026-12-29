import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ElfSyncEngine } from '../../lib/common/engine/engine';
import { FakeDriveAdapter } from '../../lib/common/engine/storage/fake-drive';

const PASSWORD = 'Correct horse battery 42!';
const FAST_KDF = { opsLimit: 1, memLimitBytes: 16 * 1024 * 1024 };
const electronPath = createRequire(import.meta.url)('electron') as string;

interface E2EContext {
  root: string;
  workspace: string;
  folder: string;
  fakeDriveDir: string;
  profileDir: string;
  userDataDir: string;
  queueFile: string;
  electronApp: ElectronApplication;
  page: Page;
}

async function queueDialogPath(queueFile: string, value: string): Promise<void> {
  await writeFile(queueFile, JSON.stringify([value]), 'utf8');
}

async function waitForMainPage(electronApp: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const main = electronApp.windows().find((candidate) => {
      if (candidate.isClosed()) return false;
      const url = candidate.url();
      return url.startsWith('file:') && url.includes('index.html');
    });
    if (main) {
      await main.waitForLoadState('domcontentloaded');
      return main;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('The ElfSync main window did not open');
}

async function launch(
  context: Omit<E2EContext, 'electronApp' | 'page'>,
  extraEnv: Record<string, string> = {},
  extraArgs: string[] = [],
): Promise<E2EContext> {
  const electronApp = await electron.launch({
    args: [path.resolve('.'), ...extraArgs],
    cwd: process.cwd(),
    env: {
      ...process.env,
      ELS_TEST_MODE: '1',
      ELS_USER_DATA: context.userDataDir,
      ELS_PROFILE_DIR: context.profileDir,
      ELS_FAKE_DRIVE_DIR: context.fakeDriveDir,
      ELS_DEVICE_NAME: 'E2E-PC',
      ELS_QUIET_MS: '150',
      ELS_TEST_KDF_FAST: '1',
      ELS_TEST_DIALOG_QUEUE: context.queueFile,
      ...extraEnv,
    },
  });
  const page = await waitForMainPage(electronApp);
  return { ...context, electronApp, page };
}

async function finishNewBackupSetup(
  page: Page,
  password: string,
): Promise<void> {
  await expect(page.getByTestId('setup-welcome')).toBeVisible();
  await page.getByTestId('start-new-backup').click();
  await page.getByTestId('sign-in-button').click();
  await expect(page.getByTestId('password-step')).toBeVisible();
  await page.getByTestId('password').fill(password);
  await page.getByTestId('password-confirm').fill(password);
  await page.getByTestId('create-vault').click();
  await expect(page.getByTestId('recovery-step')).toBeVisible();
  const key = (await page.getByTestId('recovery-key').innerText()).replace(/[^0-9A-F]/gi, '').toUpperCase();
  expect(key).toHaveLength(64);
  await page.getByTestId('recovery-ack').check();
  await page.getByTestId('recovery-suffix').fill(key.slice(-6));
  await page.getByTestId('recovery-continue').click();
  await expect(page.getByTestId('add-step')).toBeVisible();
  await page.getByTestId('add-folder').click();
  await expect(page.getByTestId('add-step').getByText('docs', { exact: true })).toBeVisible();
  await page.getByTestId('finish-setup').click();
  await expect(page.getByTestId('files-view')).toBeVisible();
  await expect(page.locator('[data-testid="items-list"] .item-card').first()).toContainText('Backed up', {
    timeout: 15_000,
  });
}

test('shows a splash screen on launch and then reveals the main window', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'elfsync-e2e-splash-'));
  const context = {
    root,
    workspace: path.join(root, 'workspace'),
    folder: path.join(root, 'workspace', 'docs'),
    fakeDriveDir: path.join(root, 'fake-drive'),
    profileDir: path.join(root, 'profile'),
    userDataDir: path.join(root, 'user-data'),
    queueFile: path.join(root, 'dialog-queue.json'),
  };
  let electronApp: ElectronApplication | null = null;
  const launchSplash = async (): Promise<ElectronApplication> =>
    electron.launch({
      args: [path.resolve('.')],
      cwd: process.cwd(),
      env: {
        ...process.env,
        ELS_TEST_MODE: '1',
        ELS_USER_DATA: context.userDataDir,
        ELS_PROFILE_DIR: context.profileDir,
        ELS_FAKE_DRIVE_DIR: context.fakeDriveDir,
        ELS_DEVICE_NAME: 'E2E-SPLASH',
        ELS_TEST_KDF_FAST: '1',
        ELS_TEST_DIALOG_QUEUE: context.queueFile,
        ELS_TEST_SPLASH_MS: '8000',
      },
    });
  try {
    electronApp = await launchSplash();
    let splash: Page | undefined;
    await expect
      .poll(() => {
        splash = electronApp!.windows().find(
          (candidate) => !candidate.isClosed() && candidate.url().startsWith('data:text/html'),
        );
        return Boolean(splash);
      }, { timeout: 15_000 })
      .toBe(true);
    await splash!.waitForSelector('[data-testid="splash-screen"]', { timeout: 5_000 });
    await expect(splash!.getByTestId('splash-screen')).toContainText('ElfSync');
    await expect(splash!.getByTestId('splash-screen')).toContainText('Your files, quietly kept.');
    await splash!.screenshot({
      path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-splash.png'),
    });
    const mainPage = await waitForMainPage(electronApp);
    await expect(mainPage.getByTestId('setup-welcome')).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => splash?.isClosed() ?? true, { timeout: 15_000 }).toBe(true);
  } finally {
    if (electronApp) await electronApp.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }).catch(() => undefined);
  }
});

test('restore mode connects with one click and advances straight to unlock', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'elfsync-e2e-restore-signin-'));
  const context = {
    root,
    workspace: path.join(root, 'workspace'),
    folder: path.join(root, 'workspace', 'docs'),
    fakeDriveDir: path.join(root, 'fake-drive'),
    profileDir: path.join(root, 'profile'),
    userDataDir: path.join(root, 'user-data'),
    queueFile: path.join(root, 'dialog-queue.json'),
  };
  let app: E2EContext | null = null;
  let seed: ElfSyncEngine | null = null;
  try {
    seed = new ElfSyncEngine({
      profileDir: path.join(root, 'seed-profile'),
      storage: new FakeDriveAdapter({ rootDir: context.fakeDriveDir }),
      deviceName: 'SEED-PC',
      kdfOverrides: FAST_KDF,
      queueTickMs: 20,
      retryBaseMs: 20,
      retryMaxMs: 100,
    });
    await seed.init();
    await seed.setupNewVault({ password: PASSWORD, destination: 'fake-drive' });
    await seed.shutdown();
    seed = null;

    app = await launch(context);
    await expect(app.page.getByTestId('setup-welcome')).toBeVisible();
    await app.page.getByTestId('restore-existing').click();
    await expect(app.page.getByTestId('signin-step')).toBeVisible();
    await expect(app.page.getByTestId('sign-in-button')).toHaveText('Connect Google Drive');
    await app.page.getByTestId('sign-in-button').click();
    await expect(app.page.getByTestId('restore-unlock-step')).toBeVisible({ timeout: 15_000 });
    await expect(app.page.getByTestId('signin-continue')).toHaveCount(0);
    await app.page.getByTestId('restore-unlock-input').fill(PASSWORD);
    await app.page.getByTestId('restore-unlock-button').click();
    await expect(app.page.getByTestId('restore-view')).toBeVisible({ timeout: 15_000 });
  } finally {
    if (seed) await seed.shutdown().catch(() => undefined);
    if (app) await app.electronApp.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }).catch(() => undefined);
  }
});

test('shows per-file progress bars while files are added and backed up', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'elfsync-e2e-progress-'));
  const workspace = path.join(root, 'workspace');
  const folder = path.join(workspace, 'docs');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'notes.txt'), 'first version\n');
  const context = {
    root,
    workspace,
    folder,
    fakeDriveDir: path.join(root, 'fake-drive'),
    profileDir: path.join(root, 'profile'),
    userDataDir: path.join(root, 'user-data'),
    queueFile: path.join(root, 'dialog-queue.json'),
  };
  let app: E2EContext | null = null;
  try {
    await queueDialogPath(context.queueFile, folder);
    app = await launch(context, { ELS_TEST_PUT_DELAY_MS: '500' });
    const { page } = app;
    await expect(page.getByTestId('setup-welcome')).toBeVisible();
    await page.getByTestId('start-new-backup').click();
    await page.getByTestId('sign-in-button').click();
    await expect(page.getByTestId('password-step')).toBeVisible();
    await page.getByTestId('password').fill(PASSWORD);
    await page.getByTestId('password-confirm').fill(PASSWORD);
    await page.getByTestId('create-vault').click();
    await expect(page.getByTestId('recovery-step')).toBeVisible();
    const key = (await page.getByTestId('recovery-key').innerText()).replace(/[^0-9A-F]/gi, '').toUpperCase();
    await page.getByTestId('recovery-ack').check();
    await page.getByTestId('recovery-suffix').fill(key.slice(-6));
    await page.getByTestId('recovery-continue').click();
    await expect(page.getByTestId('add-step')).toBeVisible();

    await page.getByTestId('add-folder').click();
    const setupProgress = page.getByTestId('processing-files');
    await expect(setupProgress).toBeVisible({ timeout: 10_000 });
    await expect(setupProgress).toContainText('notes.txt');
    const progressBar = setupProgress.getByRole('progressbar');
    await expect(progressBar).toBeVisible();
    expect(Number(await progressBar.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(15);
    await setupProgress.screenshot({
      path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-progress.png'),
    });
    await expect(page.getByTestId('add-step').getByText('docs', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(setupProgress).toHaveCount(0, { timeout: 15_000 });
    await page.getByTestId('finish-setup').click();
    await expect(page.getByTestId('files-view')).toBeVisible();
    await expect(page.locator('[data-testid="items-list"] .item-card').first()).toContainText('Backed up', {
      timeout: 15_000,
    });

    // Later edits show the same per-file progress on the Files screen.
    await writeFile(path.join(folder, 'notes.txt'), 'second version\n');
    const fileProgress = page.getByTestId('processing-files');
    await expect(fileProgress).toBeVisible({ timeout: 10_000 });
    await expect(fileProgress).toContainText('notes.txt');
    await expect(fileProgress.getByRole('progressbar')).toBeVisible();
    await expect(fileProgress).toHaveCount(0, { timeout: 15_000 });
  } finally {
    if (app) await app.electronApp.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }).catch(() => undefined);
  }
});

test('remembers the vault key securely and asks for the password when configured to', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'elfsync-e2e-lock-'));
  const workspace = path.join(root, 'workspace');
  const folder = path.join(workspace, 'docs');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'note.txt'), 'locked note\n');
  const context = {
    root,
    workspace,
    folder,
    fakeDriveDir: path.join(root, 'fake-drive'),
    profileDir: path.join(root, 'profile'),
    userDataDir: path.join(root, 'user-data'),
    queueFile: path.join(root, 'dialog-queue.json'),
  };
  let app: E2EContext | null = null;
  try {
    await queueDialogPath(context.queueFile, folder);
    app = await launch(context);
    await finishNewBackupSetup(app.page, PASSWORD);
    const encryptedKeyFile = path.join(context.userDataDir, 'secure', 'vault-key.bin');
    const stored = await readFile(encryptedKeyFile, 'utf8');
    expect(stored.length).toBeGreaterThan(20);
    // Stored through safeStorage, never plaintext JSON/key material.
    expect(stored).not.toContain('remember');
    expect(() => JSON.parse(stored)).toThrow();

    // A normal restart remembers the password and opens straight into the vault.
    await app.electronApp.close();
    app = await launch(context);
    await expect(app.page.getByTestId('app-shell')).toBeVisible({ timeout: 15_000 });
    await expect(app.page.getByTestId('files-view')).toBeVisible();
    await expect(app.page.locator('[data-testid="items-list"] .item-card').first()).toContainText('docs');

    // Set "ask every time": the stored key is cleared, and the next start is locked.
    await app.page.getByTestId('nav-settings').click();
    const askToggle = app.page.getByRole('switch', { name: /Ask for password every time/i });
    await expect(askToggle).toHaveAttribute('aria-checked', 'false');
    await askToggle.click();
    await app.page.getByTestId('save-settings').click();
    await expect(app.page.getByText('Settings are up to date')).toBeVisible({ timeout: 10_000 });
    await app.electronApp.close();
    app = await launch(context);
    await expect(app.page.getByTestId('lock-secret')).toBeVisible({ timeout: 15_000 });
    await app.page.getByTestId('lock-secret').fill('this is the wrong password');
    await app.page.getByTestId('lock-unlock').click();
    await expect(app.page.getByText(/does not unlock this vault/i)).toBeVisible();
    await expect(app.page.getByTestId('lock-secret')).toBeVisible();
    await app.page.getByTestId('lock-secret').fill(PASSWORD);
    await app.page.getByTestId('lock-unlock').click();
    await expect(app.page.getByTestId('app-shell')).toBeVisible({ timeout: 15_000 });
    await expect(app.page.getByTestId('files-view')).toBeVisible();
  } finally {
    if (app) await app.electronApp.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }).catch(() => undefined);
  }
});

test('protects a file passed from the Explorer context menu on launch', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'elfsync-e2e-context-menu-'));
  const workspace = path.join(root, 'workspace');
  const folder = path.join(workspace, 'docs');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'notes.txt'), 'first version\n');
  const extraFile = path.join(workspace, 'context-target.txt');
  await writeFile(extraFile, 'chosen from Explorer\n');
  const context = {
    root,
    workspace,
    folder,
    fakeDriveDir: path.join(root, 'fake-drive'),
    profileDir: path.join(root, 'profile'),
    userDataDir: path.join(root, 'user-data'),
    queueFile: path.join(root, 'dialog-queue.json'),
  };
  let app: E2EContext | null = null;
  try {
    await queueDialogPath(context.queueFile, folder);
    app = await launch(context);
    await finishNewBackupSetup(app.page, PASSWORD);
    await app.electronApp.close();
    app = null;

    app = await launch(context, {}, [`--backup=${extraFile}`]);
    await expect(app.page.getByTestId('files-view')).toBeVisible({ timeout: 15_000 });
    const targetCard = app.page.locator('[data-testid="items-list"] .item-card', {
      hasText: 'context-target.txt',
    });
    await expect(targetCard).toBeVisible({ timeout: 15_000 });
    await expect(targetCard).toContainText('Backed up', { timeout: 15_000 });

    // A context-menu click while ElfSync is already running arrives through
    // the single-instance channel with Chromium's switches reordered.
    const secondFile = path.join(workspace, 'context second file.txt');
    await writeFile(secondFile, 'second explorer target\n');
    const child = spawn(electronPath, [path.resolve('.'), `--backup=${secondFile}`], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ELS_TEST_MODE: '1',
        ELS_USER_DATA: context.userDataDir,
        ELS_PROFILE_DIR: context.profileDir,
        ELS_FAKE_DRIVE_DIR: context.fakeDriveDir,
        ELS_DEVICE_NAME: 'E2E-PC',
        ELS_QUIET_MS: '150',
        ELS_TEST_KDF_FAST: '1',
        ELS_TEST_DIALOG_QUEUE: context.queueFile,
      },
      stdio: 'ignore',
    });
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Second ElfSync instance exited with code ${code}`));
      });
    });
    const secondCard = app.page.locator('[data-testid="items-list"] .item-card', {
      hasText: 'context second file.txt',
    });
    await expect(secondCard).toBeVisible({ timeout: 15_000 });
    await expect(secondCard).toContainText('Backed up', { timeout: 15_000 });
  } finally {
    if (app) await app.electronApp.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }).catch(() => undefined);
  }
});

test('ElfSync Electron app: setup, backup, restore, Sync conflict merge view and settings', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'elfsync-e2e-'));
  const workspace = path.join(root, 'workspace');
  const folder = path.join(workspace, 'docs');
  await mkdir(path.join(folder, 'sub'), { recursive: true });
  const notesPath = path.join(folder, 'notes.txt');
  const configPath = path.join(folder, 'config.txt');
  const baselineConfig = 'line 1\nline 2\nline 3\n';
  await writeFile(notesPath, 'hello from the Electron window\n');
  await writeFile(configPath, baselineConfig);
  await writeFile(path.join(folder, 'sub', 'plan.md'), '# A small plan\n');

  const context: Omit<E2EContext, 'electronApp' | 'page'> = {
    root,
    workspace,
    folder,
    fakeDriveDir: path.join(root, 'fake-drive'),
    profileDir: path.join(root, 'profile'),
    userDataDir: path.join(root, 'user-data'),
    queueFile: path.join(root, 'dialog-queue.json'),
  };
  let app: E2EContext | null = null;
  let peer: ElfSyncEngine | null = null;
  try {
    await writeFile(context.queueFile, JSON.stringify([folder]), 'utf8');
    app = await launch(context);
    const { page } = app;

    // ----- Setup wizard: Start a new backup -----
    await expect(page.getByTestId('setup-welcome')).toBeVisible();
    await page.getByTestId('setup-welcome').screenshot({ path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-welcome.png') });
    await page.getByTestId('start-new-backup').click();
    await expect(page.getByTestId('signin-step')).toBeVisible();
    await expect(page.getByTestId('signin-step')).not.toContainText('google-client.json');
    await expect(page.getByTestId('signin-step')).not.toContainText('drive.file');
    await expect(page.getByTestId('signin-step')).not.toContainText('OAuth');
    await expect(page.getByTestId('signin-step')).not.toContainText('default browser');
    await expect(page.getByTestId('sign-in-button')).toHaveText('Connect Google Drive');
    await page.getByTestId('sign-in-button').click();
    // Browser sign-in advances straight to the password step with the default folder.
    await expect(page.getByTestId('password-step')).toBeVisible();
    await expect(page.getByTestId('chosen-folder')).toContainText('ElfSync');
    await page.getByTestId('change-folder').click();
    await expect(page.getByTestId('folder-step')).toBeVisible();
    await expect(page.getByTestId('folder-name')).toHaveValue('ElfSync');
    await page.getByTestId('folder-continue').click();
    await expect(page.getByTestId('password-step')).toBeVisible();
    // Password rules are shown as checks and enforced before the vault can be created.
    await page.getByTestId('password').fill('lowercase only 123!');
    await expect(page.getByTestId('password-rule-length')).toHaveAttribute('data-met', 'true');
    await expect(page.getByTestId('password-rule-capital')).toHaveAttribute('data-met', 'false');
    await expect(page.getByTestId('password-rule-number')).toHaveAttribute('data-met', 'true');
    await expect(page.getByTestId('password-rule-symbol')).toHaveAttribute('data-met', 'true');
    await expect(page.getByTestId('password-rule-capital')).not.toHaveClass(/password-rule--met/);
    await page.getByTestId('password').fill(PASSWORD);
    for (const rule of ['length', 'capital', 'number', 'symbol']) {
      await expect(page.getByTestId(`password-rule-${rule}`)).toHaveAttribute('data-met', 'true');
      await expect(page.getByTestId(`password-rule-${rule}`)).toHaveClass(/password-rule--met/);
    }
    // Confirmation validation activates once the password field loses focus.
    await page.getByTestId('password-confirm').fill('Not matching 42!');
    await expect(page.getByTestId('password-confirm-error')).toContainText('do not match');
    await expect(page.getByTestId('create-vault')).toBeDisabled();
    await page.getByTestId('password-confirm').fill(PASSWORD);
    await expect(page.getByTestId('password-confirm-error')).toHaveCount(0);
    await page.getByTestId('create-vault').click();
    await expect(page.getByTestId('recovery-step')).toBeVisible();
    const recoveryKeyText = (await page.getByTestId('recovery-key').innerText())
      .replace(/[^0-9A-F]/gi, '')
      .toUpperCase();
    expect(recoveryKeyText).toHaveLength(64);
    await page.getByTestId('save-recovery').click();
    await expect(page.getByText(/Saved to /)).toBeVisible();
    const savedRecovery = await readFile(path.join(context.profileDir, 'ElfSync-recovery-key.txt'), 'utf8');
    expect(savedRecovery).toContain('ElfSync recovery key');
    await page.getByTestId('recovery-ack').check();
    await page.getByTestId('recovery-suffix').fill(recoveryKeyText.slice(-6));
    await expect(page.getByTestId('recovery-continue')).toBeEnabled();
    await page.getByTestId('recovery-step').screenshot({ path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-recovery.png') });
    await page.getByTestId('recovery-continue').click();

    // ----- Add first folder, finish setup -----
    await expect(page.getByTestId('add-step')).toBeVisible();
    await page.getByTestId('add-folder').click();
    await expect(page.getByTestId('add-step').getByText('docs', { exact: true })).toBeVisible();
    await page.getByTestId('finish-setup').click();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.getByTestId('files-view')).toBeVisible();
    const itemCard = page.locator('[data-testid="items-list"] .item-card').first();
    await expect(itemCard).toBeVisible();
    await expect(itemCard).toContainText('docs');
    await expect(itemCard).toContainText('Backed up', { timeout: 15_000 });
    await expect(page.getByTestId('sidebar-status')).toContainText('Everything is backed up', {
      timeout: 15_000,
    });
    await page.getByTestId('files-view').screenshot({ path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-files.png') });

    // ----- Restore through the UI (download selected) -----
    await page.getByTestId('nav-restore').click();
    await expect(page.getByTestId('restore-view')).toBeVisible();
    const restoreRows = page.getByTestId('restore-row');
    await expect(restoreRows).toHaveCount(3);
    const notesRow = page.locator('[data-testid="restore-row"][data-path$="notes.txt"]');
    await expect(notesRow).toBeVisible();
    await notesRow.click();
    await expect(page.getByTestId('restore-active-path')).toContainText('notes.txt');
    await notesRow.getByTestId('restore-checkbox').check();
    const restoreTarget = path.join(workspace, 'restored-download');
    await queueDialogPath(context.queueFile, restoreTarget);
    await page.getByTestId('download-selected').click();
    await expect(page.getByTestId('restore-summary')).toBeVisible();
    await expect(page.getByTestId('restore-summary')).toContainText('Restored');
    expect(await readFile(path.join(restoreTarget, 'notes.txt'), 'utf8')).toBe(
      'hello from the Electron window\n',
    );
    await page.getByTestId('restore-summary-close').click();

    // ----- Switch the item to Sync mode and create a real two-computer conflict -----
    await page.getByTestId('nav-files').click();
    await itemCard.click();
    await expect(page.getByTestId('item-detail-view')).toBeVisible();
    await page.getByTestId('mode-sync').click();
    await expect(page.getByTestId('item-detail-view')).toContainText('Sync', { timeout: 10_000 });
    // Wait for the mode-change record to be uploaded before the peer computer reads the vault.
    await expect(page.getByTestId('sidebar-status')).toContainText('Everything is backed up', {
      timeout: 10_000,
    });

    // A second computer (plain engine) links the same synced folder and uploads an edit.
    const folderB = path.join(root, 'peer-b', 'docs');
    await mkdir(folderB, { recursive: true });
    const drive = new FakeDriveAdapter({ rootDir: context.fakeDriveDir });
    peer = new ElfSyncEngine({
      profileDir: path.join(root, 'profile-b'),
      storage: drive,
      deviceName: 'PEER-PC',
      quietMs: 2000,
      syncPollMs: 60_000,
      kdfOverrides: FAST_KDF,
      queueTickMs: 20,
      retryBaseMs: 20,
      retryMaxMs: 100,
    });
    await peer.init();
    await peer.loadVaultFromRemote();
    await peer.unlockWithPassword(PASSWORD);
    const linkable = peer.getLinkableSyncItems();
    expect(linkable).toHaveLength(1);
    const syncItem = peer.getRawState().items.find((item) => item.id === linkable[0]!.itemId)!;
    const linked = await peer.linkSyncItem(syncItem.id, folderB, { onExisting: 'overwrite' });
    expect(linked.needsDecision).toBe(false);
    for (let i = 0; i < 80 && peer.getRawState().uploadQueue.length > 0; i += 1) {
      await peer.processQueue();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await readFile(path.join(folderB, 'config.txt'), 'utf8')).toBe(baselineConfig);

    await writeFile(path.join(folderB, 'config.txt'), 'line 1\nline 2 from PEER-PC\nline 3\n');
    await peer.reconcileAll();
    await peer.backupNow();
    for (let i = 0; i < 80 && peer.getRawState().uploadQueue.length > 0; i += 1) {
      await peer.processQueue();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(peer.getRawState().uploadQueue).toHaveLength(0);

    // This computer edits the same line while it has not polled PEER-PC yet.
    await writeFile(configPath, 'line 1\nline 2 from E2E-PC\nline 3\n');
    await expect(page.getByTestId('sidebar-status')).toContainText('Everything is backed up', {
      timeout: 15_000,
    });
    // Make sure this computer's edit was backed up before checking for remote changes.
    await expect(page.getByTestId('item-detail-view')).toContainText('config.txt');

    await page.getByTestId('nav-conflicts').click();
    await expect(page.getByTestId('conflicts-view')).toBeVisible();
    await page.getByTestId('check-conflicts').click();
    const conflictCard = page.getByTestId('conflict-card').first();
    await expect(conflictCard).toBeVisible({ timeout: 20_000 });
    await expect(conflictCard).toContainText('config.txt');
    await conflictCard.getByTestId('open-merge').click();
    await expect(page.getByTestId('merge-view')).toBeVisible();
    await expect(page.getByTestId('merge-ours')).toContainText('line 2 from E2E-PC');
    await expect(page.getByTestId('merge-theirs')).toContainText('line 2 from PEER-PC');
    await page.getByTestId('conflicts-view').screenshot({ path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-merge.png') });
    const mergedText = 'line 1\nline 2 merged in the merge view\nline 3\n';
    await page.getByTestId('merge-result').fill(mergedText);
    await page.getByTestId('merge-save').click();
    await expect(page.getByTestId('conflicts-empty')).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => readFile(configPath, 'utf8'), { timeout: 10_000 }).toBe(mergedText);

    // The other computer receives the resolution on its next poll.
    await peer.pollRemote();
    await expect
      .poll(async () => readFile(path.join(folderB, 'config.txt'), 'utf8'), { timeout: 10_000 })
      .toBe(mergedText);
    expect(peer.getConflicts()).toHaveLength(0);

    // ----- Settings save -----
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('settings-view')).toBeVisible();
    const contextMenuToggle = page.getByRole('switch', {
      name: /Back up this file\/folder/i,
    });
    await expect(contextMenuToggle).toHaveAttribute('aria-checked', 'true');
    await contextMenuToggle.click();
    await page.getByTestId('setting-max-size').fill('25');
    await page.getByTestId('save-settings').click();
    await expect(page.getByText('Settings are up to date')).toBeVisible();
    await expect(page.getByTestId('settings-view')).not.toContainText('drive.file');
    await expect(page.getByTestId('settings-view')).not.toContainText('google-client.json');
    await page.getByTestId('settings-view').screenshot({ path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-settings.png') });
    // About modal shows app identity, version, license and the source link.
    await page.getByTestId('open-about').click();
    await expect(page.getByTestId('about-modal')).toBeVisible();
    await expect(page.getByTestId('about-version')).toHaveText(/^\d+\.\d+\.\d+/);
    await expect(page.getByTestId('about-modal')).toContainText('AGPL-3.0-only');
    await expect(page.getByTestId('about-source-link')).toContainText('github.com/aphoe/elfsync');
    await page.getByTestId('about-modal').screenshot({ path: path.join(process.cwd(), 'test-results', 'screenshots', 'shot-about.png') });
    await page.getByTestId('about-close').click();
    await expect(page.getByTestId('about-modal')).toHaveCount(0);
    // Settings can reconnect Google Drive with one button.
    await page.getByTestId('sign-out').click();
    await expect(page.getByTestId('settings-sign-in')).toBeVisible();
    await expect(page.getByTestId('settings-sign-in')).toContainText('Connect Google Drive');
    await page.getByTestId('settings-sign-in').click();
    await expect(page.getByTestId('sign-out')).toBeVisible();
    const snapshot = await page.evaluate(async () => {
      const api = (window as unknown as {
        elfsync: {
          invoke: (m: string, p?: unknown) => Promise<{
            settings?: { maxFileSizeBytes?: number; explorerContextMenu?: boolean };
          }>;
        };
      }).elfsync;
      return api.invoke('getSnapshot');
    });
    expect(snapshot?.settings?.maxFileSizeBytes).toBe(25 * 1024 * 1024);
    expect(snapshot?.settings?.explorerContextMenu).toBe(false);

    // Activity should show the uploads, restore and conflict resolution.
    await page.getByTestId('nav-activity').click();
    await expect(page.getByTestId('activity-view')).toBeVisible();
    await expect(page.getByTestId('activity-list')).toContainText('Restored notes.txt');
    await expect(page.getByTestId('activity-list')).toContainText('Resolved a conflict in config.txt');
  } finally {
    if (peer) await peer.shutdown().catch(() => undefined);
    if (app) await app.electronApp.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }).catch(() => undefined);
  }
});
