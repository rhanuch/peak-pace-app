// Integración sobre la app construida (dist/): paleta y tipografía de la marca, y layout en varios anchos.
// Requiere `npm run build` antes y Chrome instalado (CHROME_PATH para otra ruta).
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const CHROME =
  process.env.CHROME_PATH ??
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');

const css = readFileSync('src/style.css', 'utf8');
const rootBlock = css.match(/:root\s*{[^}]*}/)![0];
const hex = (s: string) => s.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
const norm = (c: string) => c.toLowerCase().replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
const TOKENS = new Set(hex(rootBlock).map(norm));

let server: PreviewServer;
let browser: Browser;
let page: Page;
let url: string;

beforeAll(async () => {
  server = await preview({ logLevel: 'silent', preview: { port: 4190 } });
  url = server.resolvedUrls!.local[0];
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  page.on('dialog', (d) => d.accept());
  await seed();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

/** Carga datos de ejemplo por la UI de importación, para que se dibujen todas las piezas (gráfico, tarjetas). */
async function seed() {
  const t = '2026-12-01T12:00:00.000Z';
  const backup = {
    app: 'peak-pace', schemaVersion: 2, exportedAt: t,
    exercises: [{ id: 'e1', name: 'Wall ball', normalizedName: 'wallball', createdAt: t },
      { id: 'e2', name: 'Sled push', normalizedName: 'sledpush', createdAt: t }],
    sessions: ['2026-12-01', '2026-12-08'].map((date, i) => ({ id: `s${i}`, date, durationSeconds: i ? 4720 : undefined, createdAt: t, updatedAt: t })),
    sessionExercises: [
      ...[0, 1].map((i) => ({ id: `x${i}`, sessionId: `s${i}`, exerciseId: 'e1', position: 0, measures: ['reps', 'weight'], weightUnit: 'kg', distanceUnit: 'm', createdAt: t })),
      // Hyrox: 3 medidas (el máximo), distancia en km y tiempo del ejercicio: lo más ancho que puede quedar una fila.
      { id: 'x2', sessionId: 's1', exerciseId: 'e2', position: 1, measures: ['weight', 'distance', 'time'], weightUnit: 'lb', distanceUnit: 'km', durationSeconds: 250, createdAt: t },
    ],
    exerciseSets: [
      ...[0, 1].map((i) => ({ id: `w${i}`, sessionExerciseId: `x${i}`, position: 0, reps: 20, weight: 9 + i, isPersonalBest: i === 1, createdAt: t })),
      { id: 'w2', sessionExerciseId: 'x2', position: 0, weight: 335.5, distance: 0.05, durationSeconds: 3725, isPersonalBest: true, notes: 'Sin parar', createdAt: t },
    ],
  };
  const file = join(mkdtempSync(join(tmpdir(), 'peak-pace-')), 'backup.json');
  writeFileSync(file, JSON.stringify(backup));
  await page.goto(`${url}#/settings`, { waitUntil: 'networkidle0' });
  const imported = new Promise((r) => page.once('dialog', r));
  await (await page.$('input[type=file]'))!.uploadFile(file);
  await imported;
}

const VIEWS: Record<string, string> = {
  inicio: '#/',
  sesión: '#/sessions/s1',
  ejercicios: '#/exercises',
  historial: '#/exercises/e1',
  ajustes: '#/settings',
};

async function open(hash: string) {
  await page.goto(url + hash);
  await page.waitForSelector('main');
  if (hash.startsWith('#/sessions/')) {
    // fila en edición: sus acciones también deben caber (puede seguir abierta si se repite la misma URL)
    if (!(await page.$('.set-row.editing'))) await page.click('button[aria-label^="Editar serie 1:"]');
    await page.waitForSelector('.set-row.editing');
    // secciones opcionales abiertas: los chips de medidas también deben respetar paleta y ancho
    for (const d of await page.$$('details.optional:not([open])')) await d.evaluate((e) => ((e as HTMLDetailsElement).open = true));
    await page.type('#add-exercise', 'nuevo'); // muestra «Crear «nuevo»»
  }
}

/** Colores y fuentes que el navegador realmente aplica a cada elemento visible. */
const audit = () =>
  page.evaluate(async () => {
    await document.fonts.ready;
    const ctx = document.createElement('canvas').getContext('2d')!;
    const norm = (c: string) => { ctx.fillStyle = '#123456'; ctx.fillStyle = c; return ctx.fillStyle.toLowerCase(); };
    const props = ['color', 'background-color', 'border-top-color', 'border-bottom-color', 'border-left-color', 'border-right-color'];
    const colors: string[] = [];
    const fonts: { el: string; family: string }[] = [];
    for (const el of document.querySelectorAll<HTMLElement | SVGElement>('#app *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const name = `${el.tagName.toLowerCase()}${el.getAttribute('class') ? '.' + el.getAttribute('class')!.replace(/ /g, '.') : ''}`;
      const ps = el instanceof SVGElement ? [...props, 'fill', 'stroke'] : props;
      for (const p of ps) {
        const v = cs.getPropertyValue(p);
        if (!v || v === 'none' || v === 'transparent' || /rgba\(.*,\s*0\)$/.test(v)) continue;
        colors.push(`${norm(v)} ← ${name} ${p}`);
      }
      if ([...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()) || el instanceof HTMLInputElement)
        fonts.push({ el: name, family: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim() });
    }
    return {
      colors,
      fonts,
      loadedFonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '')),
    };
  });

describe('marca en el código', () => {
  test('style.css define los colores solo en :root', () => {
    expect(hex(css.replace(rootBlock, ''))).toEqual([]);
    expect(css).not.toMatch(/\brgba?\(|\bhsla?\(/);
  });

  test('manifest e index.html usan los colores de la marca', () => {
    const manifest = JSON.parse(readFileSync('src/manifest.webmanifest', 'utf8'));
    const themeColor = readFileSync('index.html', 'utf8').match(/name="theme-color" content="([^"]+)"/)![1];
    for (const c of [manifest.theme_color, manifest.background_color, themeColor]) expect(TOKENS).toContain(norm(c));
  });
});

describe.each(Object.entries(VIEWS))('vista %s', (_, hash) => {
  test('solo usa colores de la paleta y las dos familias tipográficas (Michroma, Inter)', async () => {
    await open(hash);
    const { colors, fonts, loadedFonts } = await audit();
    expect(loadedFonts, 'las fuentes deben cargarse desde dist/').toEqual(expect.arrayContaining(['Michroma', 'Inter']));
    expect(colors.filter((c) => !TOKENS.has(c.split(' ← ')[0]))).toEqual([]);
    expect(fonts.filter((f) => f.family !== 'Michroma' && f.family !== 'Inter')).toEqual([]);
  });

  test('los títulos van en Michroma', async () => {
    await open(hash);
    const display = await page.$$eval('h1, h2', (els) =>
      els.map((e) => getComputedStyle(e).fontFamily.split(',')[0].replace(/["']/g, '').trim()));
    expect(display.length).toBeGreaterThan(0);
    expect(new Set(display)).toEqual(new Set(['Michroma']));
  });
});

test('el acento lima marca la acción principal y el estado activo', async () => {
  const accent = norm(rootBlock.match(/--accent:\s*(#[0-9a-f]+)/i)![1]);
  await open('#/sessions/s1');
  const active = await page.$eval('.seg [aria-pressed=true]', (e) => getComputedStyle(e).backgroundColor);
  await open('#/exercises/e1');
  const chart = await page.$eval('.chart polyline', (e) => getComputedStyle(e).stroke);
  await open('#/');
  const primary = await page.$eval('button.primary', (e) => getComputedStyle(e).backgroundColor);
  const toHex = (rgb: string) => '#' + rgb.match(/\d+/g)!.slice(0, 3).map((n) => (+n).toString(16).padStart(2, '0')).join('');
  expect([active, chart, primary].map(toHex)).toEqual([accent, accent, accent]);
});

describe.each([320, 390, 768])('ancho %ipx', (width) => {
  test.each(Object.entries(VIEWS))('vista %s: nada se sale de la pantalla', async (_, hash) => {
    await page.setViewport({ width, height: 800 });
    await open(hash);
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('#app *')]
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
        .map((el) => `${el.tagName.toLowerCase()}.${el.className} → ${Math.round(el.getBoundingClientRect().right)}px`));
    expect(overflow).toEqual([]);
    await page.setViewport({ width: 390, height: 844 });
  });
});
