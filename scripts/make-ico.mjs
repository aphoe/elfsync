import { readFile, writeFile } from 'node:fs/promises';
import pngToIco from 'png-to-ico';

const sizes = [16, 32, 48, 64, 128, 256];
const buffers = await Promise.all(
  sizes.map((size) => readFile(new URL(`../build/icon-${size}.png`, import.meta.url))),
);
const ico = await pngToIco(buffers);
await writeFile(new URL('../build/icon.ico', import.meta.url), ico);
console.log('icon.ico generated');
