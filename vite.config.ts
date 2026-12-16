import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex').slice(0, 10);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * PWA en el build:
 * - los archivos de public/ (íconos, fuente) y el manifest se referencian con ?v=<hash de contenido>,
 *   para que ningún caché sirva un ícono viejo bajo la misma URL;
 * - emite el manifest con esas URLs y lo enlaza en index.html;
 * - emite sw.js con la lista de precache y una versión que cambia con el contenido.
 */
const pwa = (): Plugin => ({
  name: 'peak-pace-pwa',
  apply: 'build',
  enforce: 'post',
  generateBundle(_, bundle) {
    const versioned: Record<string, string> = {};
    for (const f of readdirSync('public', { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue;
      const path = `${f.parentPath}/${f.name}`.replace(/^public\//, '');
      versioned[path] = `${path}?v=${hash(readFileSync(`public/${path}`))}`;
    }

    const manifest = JSON.parse(readFileSync('src/manifest.webmanifest', 'utf8'));
    for (const icon of manifest.icons) icon.src = versioned[icon.src];
    const manifestSource = JSON.stringify(manifest);
    this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: manifestSource });
    versioned['manifest.webmanifest'] = `manifest.webmanifest?v=${hash(manifestSource)}`;

    for (const f of Object.values(bundle)) {
      if (f.type !== 'asset' || !/\.(html|css)$/.test(f.fileName)) continue;
      let s = String(f.source);
      for (const [path, url] of Object.entries(versioned))
        s = s.replace(new RegExp(`(?<=/)${escape(path)}(?=["')])`, 'g'), url);
      if (f.fileName === 'index.html')
        s = s.replace('</head>', `  <link rel="manifest" href="./${versioned['manifest.webmanifest']}" />\n  </head>`);
      f.source = s;
    }

    const assets = ['./', ...Object.keys(bundle).map((k) => versioned[k] ?? k), ...Object.values(versioned)];
    const unique = [...new Set(assets)].filter((a) => a !== 'manifest.webmanifest').map((a) => (a === './' ? a : `./${a}`));
    const version = hash(unique.join() + Object.values(bundle).map((f) => (f.type === 'chunk' ? f.code : f.source)).join());
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: `const VERSION = "${version}";\nconst ASSETS = ${JSON.stringify(unique)};\n` + readFileSync('src/sw.js', 'utf8'),
    });
  },
});

export default defineConfig({
  base: './',
  plugins: [pwa()],
});
