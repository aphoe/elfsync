import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * Embed the gitignored project-root google-client.json into the built main
 * bundle so release installers connect without users handling credentials.
 * When the root file is absent, stale embedded copies are removed.
 */
export async function embedGoogleClientConfig(rootDir = process.cwd(), outDir = 'dist-electron') {
  const source = path.join(rootDir, 'google-client.json');
  const target = path.join(outDir, 'google-client.json');
  await mkdir(outDir, { recursive: true });
  try {
    await copyFile(source, target);
    return true;
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') {
      await rm(target, { force: true });
      return false;
    }
    throw error;
  }
}
