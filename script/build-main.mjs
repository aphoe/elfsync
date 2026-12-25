import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { embedGoogleClientConfig } from './embed-google-client.mjs';

const shared = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: false,
  logLevel: 'info',
  external: [
    'electron',
    'electron-updater',
    'chokidar',
    'ignore',
    'node-diff3',
    'libsodium-wrappers-sumo',
  ],
};

await mkdir('dist-electron', { recursive: true });
await mkdir('dist/decrypt-cli', { recursive: true });
const embeddedGoogleClient = await embedGoogleClientConfig(process.cwd(), 'dist-electron');
if (embeddedGoogleClient) {
  console.log('Embedded google-client.json for the bundled Google Drive connection');
}

await Promise.all([
  build({
    ...shared,
    entryPoints: ['lib/browser/main.ts'],
    outfile: 'dist-electron/main.cjs',
  }),
  build({
    ...shared,
    entryPoints: ['lib/preload_realm/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
  }),
  build({
    ...shared,
    entryPoints: ['lib/utility/engine-host.ts'],
    outfile: 'dist-electron/engine-host.cjs',
  }),
  build({
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: false,
    logLevel: 'info',
    entryPoints: ['lib/decrypt-cli/main.ts'],
    outfile: 'dist/decrypt-cli/elfsync-decrypt.cjs',
  }),
]);
