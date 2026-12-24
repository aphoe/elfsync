import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve('apps/desktop/src/renderer'),
  base: './',
  publicDir: path.resolve('assets'),
  plugins: [react()],
  build: {
    outDir: path.resolve('dist-renderer'),
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
    assetsInlineLimit: 0,
  },
});
