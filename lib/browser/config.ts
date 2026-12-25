import { app } from 'electron';
import os from 'node:os';
import path from 'node:path';

export interface AppConfig {
  testMode: boolean;
  useFakeDrive: boolean;
  profileDir: string;
  fakeDriveDir: string;
  deviceName: string;
  initialRootName: string;
  quietMs?: number;
  fastKdf: boolean;
}

/**
 * Reads the process environment and applies the profile paths Electron needs
 * before the app is ready (userData and the Windows app user model ID).
 */
export function initializeConfig(): AppConfig {
  const testMode = process.env.ELS_TEST_MODE === '1';
  if (process.env.ELS_USER_DATA) {
    app.setPath('userData', path.resolve(process.env.ELS_USER_DATA));
  }
  if (testMode) {
    // Keep test notifications from stealing focus on the developer desktop.
    app.setAppUserModelId('com.elfsync.app.test');
  } else {
    app.setAppUserModelId('com.elfsync.app');
  }

  const profileDir = process.env.ELS_PROFILE_DIR
    ? path.resolve(process.env.ELS_PROFILE_DIR)
    : path.join(app.getPath('userData'), 'profile');
  const fakeDriveDir = process.env.ELS_FAKE_DRIVE_DIR
    ? path.resolve(process.env.ELS_FAKE_DRIVE_DIR)
    : path.join(app.getPath('userData'), 'fake-drive');
  const useFakeDrive = testMode || Boolean(process.env.ELS_FAKE_DRIVE_DIR);
  const deviceName = process.env.ELS_DEVICE_NAME || os.hostname() || 'Windows PC';
  const initialRootName = process.env.ELS_ROOT_NAME || 'ElfSync';
  const quietMs = process.env.ELS_QUIET_MS ? Number(process.env.ELS_QUIET_MS) : undefined;
  const fastKdf = testMode || process.env.ELS_TEST_KDF_FAST === '1';

  return {
    testMode,
    useFakeDrive,
    profileDir,
    fakeDriveDir,
    deviceName,
    initialRootName,
    quietMs,
    fastKdf,
  };
}

export function resourcePath(relative: string): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, relative)
    : path.join(app.getAppPath(), relative);
}

export function rendererIndexPath(): string {
  return path.join(__dirname, '..', 'dist-renderer', 'index.html');
}

export function engineHostPath(): string {
  return path.join(__dirname, 'engine-host.cjs');
}
