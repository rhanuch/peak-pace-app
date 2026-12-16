import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** Emite sw.js con la lista de archivos a precachear y una versión que cambia con el contenido. */
const serviceWorker = (): Plugin => ({
  name: 'peak-pace-sw',
  apply: 'build',
  generateBundle(_, bundle) {
    const files = [
      ...Object.keys(bundle),
      ...readdirSync('public', { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => `${f.parentPath}/${f.name}`.replace(/^public\//, '')),
    ].sort();
    const hash = createHash('sha256');
    for (const f of Object.values(bundle)) hash.update(f.type === 'chunk' ? f.code : f.source);
    const assets = ['./', ...files.map((f) => `./${f}`)];
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source:
        `const VERSION = ${JSON.stringify(hash.digest('hex').slice(0, 12))};\n` +
        `const ASSETS = ${JSON.stringify(assets)};\n` +
        readFileSync('src/sw.js', 'utf8'),
    });
  },
});

export default defineConfig({
  base: './',
  plugins: [serviceWorker()],
});
