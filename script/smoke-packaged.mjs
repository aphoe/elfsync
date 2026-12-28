import { _electron as electron } from 'playwright';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const exe = path.resolve('release/win-unpacked/ElfSync.exe');
const toolDir = path.join(path.dirname(exe), 'resources', 'decrypt-tool');
const toolWrapper = path.join(toolDir, 'elfsync-decrypt.cmd');
const toolBundle = path.join(toolDir, 'elfsync-decrypt.cjs');
if (!existsSync(toolWrapper) || !existsSync(toolBundle)) {
  throw new Error('The offline decryption tool was not packaged in resources/decrypt-tool');
}
const trayBuildDir = path.join(path.dirname(exe), 'resources', 'build');
for (let frame = 0; frame < 8; frame += 1) {
  if (!existsSync(path.join(trayBuildDir, `tray-loader-${frame}.png`))) {
    throw new Error(`Tray loader frame ${frame} was not packaged in resources/build`);
  }
}
const root = await mkdtemp(path.join(tmpdir(), 'elfsync-packaged-'));
const queueFile = path.join(root, 'queue.json');
await writeFile(queueFile, '[]', 'utf8');
let app;
try {
  app = await electron.launch({
    executablePath: exe,
    args: [],
    cwd: path.dirname(exe),
    env: {
      ...process.env,
      ELS_TEST_MODE: '1',
      ELS_USER_DATA: path.join(root, 'user-data'),
      ELS_PROFILE_DIR: path.join(root, 'profile'),
      ELS_FAKE_DRIVE_DIR: path.join(root, 'fake-drive'),
      ELS_DEVICE_NAME: 'PACKAGED-TEST',
      ELS_TEST_KDF_FAST: '1',
      ELS_TEST_DIALOG_QUEUE: queueFile,
    },
  });
  let page;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    page = app.windows().find((candidate) => {
      if (candidate.isClosed()) return false;
      const url = candidate.url();
      return url.startsWith('file:') && url.includes('index.html');
    });
    if (page) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!page) throw new Error('The ElfSync main window did not open');
  await page.waitForSelector('[data-testid="setup-welcome"]', { timeout: 20000 });
  const title = await page.title();
  const hasBrand = await page.locator('.brand-mark').first().isVisible();
  console.log(`packaged smoke OK: ${title} brand=${hasBrand} decryptTool=${existsSync(toolWrapper)}`);
} finally {
  if (app) await app.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => undefined);
}
