/**
 * Test-only child process used by the crash-safety test. It runs a real engine
 * against a fake Drive folder and kills itself at a named upload stage.
 */
import { ElfSyncEngine } from '../../packages/engine/src/engine';
import { FakeDriveAdapter } from '../../packages/engine/src/storage/fake-drive';

async function main(): Promise<void> {
  const driveDir = process.env.ELS_DRIVE_DIR!;
  const profileDir = process.env.ELS_PROFILE_DIR!;
  const sourceFile = process.env.ELS_SOURCE_FILE!;
  const stage = process.env.ELS_STAGE!;
  const deviceName = process.env.ELS_DEVICE_NAME ?? 'CRASH-PC';
  const password = process.env.ELS_PASSWORD!;
  const drive = new FakeDriveAdapter({ rootDir: driveDir });
  const engine = new ElfSyncEngine({
    profileDir,
    storage: drive,
    deviceName,
    quietMs: 5000,
    kdfOverrides: { opsLimit: 1, memLimitBytes: 16 * 1024 * 1024 },
    queueTickMs: 15,
    retryBaseMs: 15,
    retryMaxMs: 80,
    testHooks: {
      onStage: (currentStage, job) => {
        if (job?.kind !== 'upsert-version') return;
        if (currentStage === stage) {
          process.kill(process.pid, 'SIGKILL');
        }
      },
    },
  });
  await engine.init();
  await engine.setupNewVault({ password });
  await engine.addItem(sourceFile);
  await engine.shutdown();
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 99;
});
