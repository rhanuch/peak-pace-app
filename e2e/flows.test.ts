// Integración interactiva sobre la app construida (dist/): clics, teclado y diálogos reales, como una persona.
// Cada botón y diálogo de la app debe estar cubierto aquí (ver AGENTS.md).
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const CHROME =
  process.env.CHROME_PATH ??
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');

const tmp = mkdtempSync(join(tmpdir(), 'peak-pace-flows-'));
const PHOTO = join(tmp, 'pizarra.png');
writeFileSync(PHOTO, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));

let server: PreviewServer;
let browser: Browser;
let page: Page;
let url: string;
let lastAlert = '';
let hyroxUrl = '';
const errors: string[] = [];

beforeAll(async () => {
  server = await preview({ logLevel: 'silent', preview: { port: 4191 } });
  url = server.resolvedUrls!.local[0];
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  page.on('dialog', (d) => { lastAlert = d.message(); return d.accept(); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url, { waitUntil: 'networkidle0' });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const settle = () => new Promise((r) => setTimeout(r, 300));
const text = () => page.$eval('#app', (e) => (e as HTMLElement).innerText);
async function clickText(selector: string, label: string) {
  for (const el of await page.$$(selector))
    if ((await el.evaluate((e) => e.textContent!.trim())) === label) { await el.click(); return settle(); }
  throw new Error(`no hay ${selector} «${label}»`);
}
const toastText = () => page.$eval('.toast', (e) => (e.classList.contains('show') ? (e as HTMLElement).innerText : ''));
const addDisabled = () => page.$eval('.block .set-row.adding button[type=submit]', (b) => (b as HTMLButtonElement).disabled);
const isOpen = (selector: string) => page.$eval(selector, (d) => (d as HTMLDialogElement).open);
/** Filas de series por ejercicio, como texto: «n medida1 medida2…». */
const setRows = () =>
  page.$$eval('.block', (bs) => bs.map((b) =>
    [...b.querySelectorAll<HTMLElement>('.set-row:not(.set-head):not(.adding):not(.editing)')]
      // celda por celda: innerText de una fila-botón no separa las celdas en Chrome de Linux
      .map((r) => [...r.children].map((c) => c.textContent!.trim()).filter(Boolean).join(' '))));
async function fillAddRow(block: number, reps: string, weight: string) {
  const row = (await page.$$('.block .set-row.adding'))[block];
  const [r, w] = await row.$$('input[type=text]');
  await r.type(reps);
  await w.type(weight);
  expect(await row.$('.pb-toggle, input[type=checkbox]')).toBeNull(); // el PB no se marca a mano
  await (await row.$('button[type=submit]'))!.click();
  await settle();
}

describe('inicio', () => {
  test('«Instalar app» abre la hoja y se cierra con Listo, Escape y tocando afuera', async () => {
    await clickText('footer button', 'Instalar app');
    expect(await isOpen('dialog.sheet')).toBe(true);
    await clickText('dialog.sheet button', 'Listo');
    expect(await isOpen('dialog.sheet')).toBe(false);

    await clickText('footer button', 'Instalar app');
    await page.keyboard.press('Escape'); await settle();
    expect(await isOpen('dialog.sheet')).toBe(false);

    await clickText('footer button', 'Instalar app');
    await page.mouse.click(195, 20); await settle(); // fondo, sobre la hoja
    expect(await isOpen('dialog.sheet')).toBe(false);
  });
});

describe('sesión', () => {
  test('nueva sesión con foto, que se abre en grande y se cierra', async () => {
    await clickText('button', '+ Nueva sesión');
    expect(page.url()).toContain('#/sessions/');
    await (await page.$$('.photo input[type=file]'))[1].uploadFile(PHOTO);
    await page.waitForSelector('.photo-thumb img');
    await page.click('.photo-thumb'); await settle();
    expect(await isOpen('dialog.photo-dialog')).toBe(true);
    await clickText('dialog.photo-dialog button', 'Cerrar');
    expect(await isOpen('dialog.photo-dialog')).toBe(false);
  });

  test('crear ejercicio desde el buscador y cambiar a lb', async () => {
    await page.type('#add-exercise', 'Wall ball'); await settle();
    await clickText('.suggest button', 'Crear «Wall ball»');
    await clickText('.block .seg button', 'lb');
    expect(await page.$eval('.block .seg [aria-pressed=true]', (b) => b.textContent)).toBe('lb');
    expect(await text()).toContain('Peso (lb)');
  });

  test('las notas se guardan solas al escribir, sin perder el cursor, y se ve «Guardado»', async () => {
    await page.type('#session-notes', 'Hero WOD');
    await new Promise((r) => setTimeout(r, 1000)); // pausa al escribir, sin salir del campo
    expect(await toastText()).toContain('Guardado');
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('session-notes');
    await page.reload({ waitUntil: 'networkidle0' }); await settle();
    expect(await page.$eval('#session-notes', (t) => (t as HTMLTextAreaElement).value)).toBe('Hero WOD');
  });

  test('«Agregar» solo se activa con datos; «Repetir» y «Deshacer» son explícitos', async () => {
    expect(await addDisabled()).toBe(true);
    await fillAddRow(0, '20', '9');
    await expect.poll(setRows).toEqual([['1 20 9']]);
    expect(await toastText()).toContain('Serie 1 agregada');
    expect(await addDisabled()).toBe(true); // la fila nueva queda vacía: tocar Agregar de nuevo no hace nada

    await clickText('.block .set-row.adding button', 'Repetir 20 reps · 9 lb');
    await expect.poll(setRows).toEqual([['1 20 9', '2 20 9']]);
    await clickText('.toast button', 'Deshacer');
    await expect.poll(setRows).toEqual([['1 20 9']]);

    await fillAddRow(0, '20', '9');
    await expect.poll(setRows).toEqual([['1 20 9', '2 20 9']]);
  });

  test('editar una serie: guardar, cancelar y borrar', async () => {
    const edit = async (n: number) => { await page.click(`.block button[aria-label^="Editar serie ${n}:"]`); await settle(); };
    await edit(1);
    const reps = await page.$('.set-row.editing input[type=text]');
    await reps!.click({ count: 3 }); await reps!.type('15');
    await page.click('.set-row.editing button[type=submit]'); await settle();
    await expect.poll(setRows).toEqual([['1 15 9', '2 20 9']]);

    await edit(1);
    await clickText('.set-row.editing button', 'Cancelar');
    expect(await page.$('.set-row.editing')).toBeNull();

    await page.focus('.block button[aria-label^="Editar serie 1:"]'); // también con teclado: la fila es un botón
    await page.keyboard.press('Enter'); await settle();
    expect(await page.$('.set-row.editing')).not.toBeNull();
    await clickText('.set-row.editing button', 'Cancelar');

    await edit(1);
    await clickText('.set-row.editing button', 'Borrar serie');
    await expect.poll(setRows).toEqual([['1 20 9']]);
    await clickText('.toast button', 'Deshacer');
    await expect.poll(setRows).toEqual([['1 15 9', '2 20 9']]);
    await edit(1);
    await clickText('.set-row.editing button', 'Borrar serie');
    await expect.poll(setRows).toEqual([['1 20 9']]);
  });

  test('la siguiente sesión sugiere el ejercicio existente y su unidad', async () => {
    await page.goto(url); await settle();
    await clickText('button', '+ Nueva sesión');
    await page.type('#add-exercise', 'wall BALL'); await settle();
    expect(await page.$$eval('.suggest button', (bs) => bs.map((b) => b.textContent))).toEqual(['Wall ball']);
    await clickText('.suggest button', 'Wall ball');
    expect(await page.$eval('.block .seg [aria-pressed=true]', (b) => b.textContent)).toBe('lb');
    await page.$eval('#session-date', (i) => { (i as HTMLInputElement).value = '2026-12-20'; i.dispatchEvent(new Event('change')); });
    await settle();
    await fillAddRow(0, '15', '14', true);
  });

  test('quitar un ejercicio de la sesión', async () => {
    await page.type('#add-exercise', 'Burpee'); await settle();
    await clickText('.suggest button', 'Crear «Burpee»');
    await page.click('.block:last-of-type button[aria-label="Quitar Burpee de la sesión"]'); await settle();
    expect(await page.$$eval('.block h2', (hs) => hs.map((h) => h.textContent))).toEqual(['Wall ball']);
  });

  test('«Terminar sesión» vuelve al inicio', async () => {
    expect(await page.$('header nav')).toBeNull(); // fuera del inicio: ‹ y el título, sin los enlaces
    await page.type('#session-notes', ' ok'); await new Promise((r) => setTimeout(r, 900));
    expect(await toastText()).not.toBe(''); // hay un aviso a la vista («Guardado» o el Deshacer de antes)
    await clickText('a', 'Terminar sesión');
    expect(await toastText()).toBe(''); // el aviso no sigue en la vista nueva
    expect(await page.$('header nav')).not.toBeNull(); // la navegación solo vive en el inicio
    expect(new URL(page.url()).hash).toBe('#/');
    expect((await page.$$('.card')).length).toBe(2);
  });
});

describe('ejercicios', () => {
  test('historial con gráfico', async () => {
    await page.goto(`${url}#/exercises`); await settle();
    await clickText('.rows a', 'Wall ball');
    expect(await page.$('.chart polyline')).not.toBeNull();
    const dates = await page.$$eval('.block h2', (hs) => hs.map((h) => h.textContent));
    expect(dates.every((d) => /^\d{1,2} \S+ \d{4}$/.test(d!))).toBe(true); // solo la fecha, sin el día de la semana
    expect(await page.$eval('.chart figcaption', (e) => e.textContent)).toBe('Peso máximo por sesión (kg)');
  });

  test('renombrar y eliminar dentro del ejercicio (sin ✎ en la lista)', async () => {
    await page.goto(`${url}#/exercises`); await settle();
    expect(await page.$('.rows button')).toBeNull();
    await clickText('.rows a', 'Wall ball');
    await page.click('#exercise-name', { count: 3 }); await page.type('#exercise-name', 'Wall balls');
    await page.keyboard.press('Tab'); await settle();
    expect(await page.$eval('h1', (e) => e.textContent)).toBe('Wall balls');
    await page.click('#exercise-name', { count: 3 }); await page.keyboard.press('Backspace'); await page.keyboard.press('Tab'); await settle();
    expect(await page.$eval('#exercise-name', (e) => (e as HTMLInputElement).value)).toBe('Wall balls'); // vacío no se guarda

    await page.goto(`${url}#/exercises`); await settle();
    await clickText('.rows a', 'Burpee');
    await clickText('button', 'Eliminar ejercicio');
    expect(new URL(page.url()).hash).toBe('#/exercises');
    expect(await page.$$eval('.rows a', (as) => as.map((a) => a.textContent))).toEqual(['Wall balls']);
  });
});

describe('medidas y tiempos (Hyrox o cualquier entrenamiento)', () => {
  const durations = () => page.$$eval('.duration input', (is) => is.filter((i) => i.checkVisibility()).map((i) => (i as HTMLInputElement).value));

  test('elegir medidas (máximo 3), unidad de distancia y tiempo por serie', async () => {
    await page.goto(url); await settle();
    await clickText('button', '+ Nueva sesión');
    await page.type('#add-exercise', 'Sled push'); await settle();
    await clickText('.suggest button', 'Crear «Sled push»');
    expect(await page.$$eval('.block details', (ds) => ds.map((d) => (d as HTMLDetailsElement).open))).toEqual([false, false]); // plegadas hasta que se tocan
    await clickText('.block summary', 'Medidas');
    for (const m of ['Reps', 'Distancia', 'Tiempo']) await clickText('.block .chips button', m);
    expect(await page.$$eval('.block .chips button:disabled', (bs) => bs.map((b) => b.textContent))).toEqual(['Reps', 'Calorías']);
    await clickText('.block .seg button', 'km');
    expect(await page.$$eval('.block .set-head span', (ss) => ss.map((s) => s.textContent))).toEqual(['Serie', 'Peso (kg)', 'Dist. (km)', 'Tiempo']);

    const row = (await page.$('.block .set-row.adding'))!;
    const [w, d, t] = await row.$$('input[type=text]');
    await w.type('152'); await d.type('0,05'); await t.type('abc');
    await (await row.$('button[type=submit]'))!.click(); await settle();
    expect(lastAlert).toContain('minutos:segundos'); // error que dice qué hacer, y no se agrega nada
    await expect.poll(setRows).toEqual([[]]);
    expect(await w.evaluate((i) => (i as HTMLInputElement).value)).toBe('152'); // lo escrito sigue ahí
    await t.click({ count: 3 }); await t.type('205'); // como un cronómetro: 2:05
    await (await row.$('button[type=submit]'))!.click(); await settle();
    await expect.poll(setRows).toEqual([['1 152 0,05 2:05']]);
    await clickText('.block .set-row.adding button', 'Repetir 152 kg · 0,05 km · 2:05');
    await expect.poll(setRows).toEqual([['1 152 0,05 2:05', '2 152 0,05 2:05']]);
    const [w3, d3, t3] = await (await page.$('.block .set-row.adding'))!.$$('input[type=text]');
    await w3.type('152'); await d3.type('0,05'); await t3.type('1:45.3'); // décimas: no se leen como h:min:s
    await (await page.$('.block .set-row.adding button[type=submit]'))!.click(); await settle();
    await expect.poll(setRows).toEqual([['1 152 0,05 2:05', '2 152 0,05 2:05', '3 152 0,05 1:45,3']]);
    await page.click('button[aria-label^="Editar serie 3:"]'); await settle();
    await clickText('.set-row.editing button', 'Borrar serie'); // la deja como estaba para los tests que siguen
    hyroxUrl = page.url();
  });

  test('tiempo del ejercicio y tiempo total son opcionales, en h/min/s, y quedan guardados', async () => {
    expect(await durations()).toEqual([]); // plegados mientras no se usan
    await clickText('.block summary', 'Tiempo del bloque');
    const [, em, es] = await page.$$('.block .duration input');
    await em.type('4'); await es.type('10');
    await clickText('summary', 'Tiempo total');
    const [th, tm, ts] = await page.$$('main > details .duration input');
    await th.type('1'); await tm.type('18'); await ts.type('40');
    await new Promise((r) => setTimeout(r, 1000)); // se guarda solo al hacer una pausa, sin salir del campo
    await page.reload({ waitUntil: 'networkidle0' }); await settle();
    expect(await durations()).toEqual(['1', '18', '40', '', '4', '10']); // con valor, se abren solos
    expect(await text()).toContain('Dist. (km)');
  });

  test('la siguiente vez el ejercicio trae sus medidas y unidades', async () => {
    await page.goto(url); await settle();
    await clickText('button', '+ Nueva sesión');
    await page.type('#add-exercise', 'sled'); await settle();
    await clickText('.suggest button', 'Sled push');
    expect(await page.$$eval('.block .set-head span', (ss) => ss.map((s) => s.textContent))).toEqual(['Serie', 'Peso (kg)', 'Dist. (km)', 'Tiempo']);
    expect(await page.$$eval('.block .seg [aria-pressed=true]', (bs) => bs.map((b) => b.textContent))).toEqual(['kg', 'km']);
    await clickText('button', 'Eliminar sesión');
    expect((await page.$$('.card')).length).toBe(3);
  });

  test('una base de datos de la versión anterior se migra sin perder nada', async () => {
    const ctx = await browser.createBrowserContext();
    const old = await ctx.newPage();
    old.on('pageerror', (e) => errors.push(e.message));
    await old.goto(`${url}icons/icon.svg`); // mismo origen, sin correr la app
    await old.evaluate(() => new Promise<void>((ok, fail) => {
      const r = indexedDB.open('peak-pace', 1);
      r.onupgradeneeded = () => {
        const d = r.result, t = new Date();
        d.createObjectStore('exercises', { keyPath: 'id' }).createIndex('normalizedName', 'normalizedName', { unique: true });
        d.createObjectStore('sessions', { keyPath: 'id' }).createIndex('date', 'date');
        const se = d.createObjectStore('sessionExercises', { keyPath: 'id' });
        se.createIndex('sessionId', 'sessionId'); se.createIndex('exerciseId', 'exerciseId');
        d.createObjectStore('exerciseSets', { keyPath: 'id' }).createIndex('sessionExerciseId', 'sessionExerciseId');
        const tx = r.transaction!;
        tx.objectStore('exercises').add({ id: 'e', name: 'Wall ball', normalizedName: 'wallball', createdAt: t });
        tx.objectStore('sessions').add({ id: 's', date: '2026-11-01', createdAt: t, updatedAt: t });
        tx.objectStore('sessionExercises').add({ id: 'x', sessionId: 's', exerciseId: 'e', position: 0, weightUnit: 'lb', createdAt: t });
        tx.objectStore('exerciseSets').add({ id: 'w', sessionExerciseId: 'x', position: 0, reps: 20, weight: 9, isPersonalBest: false, createdAt: t });
      };
      r.onsuccess = () => { r.result.close(); ok(); };
      r.onerror = () => fail(r.error);
    }));
    await old.goto(`${url}#/sessions/s`); await old.waitForSelector('.block');
    const block = await old.$eval('.block', (e) => (e as HTMLElement).innerText);
    expect(block).toContain('Reps');
    expect(block).toContain('Peso (lb)');
    expect(await old.$eval('.block .set-row:not(.set-head)', (e) => (e as HTMLElement).innerText.replace(/[✎\s]+/g, ' ').trim())).toBe('1 20 9');
    await ctx.close();
  });
});

describe('respaldo y offline', () => {
  const durations = () => page.$$eval('.duration input', (is) => is.filter((i) => i.checkVisibility()).map((i) => (i as HTMLInputElement).value));
  test('exportar, borrar todo e importar devuelve los datos', async () => {
    const cdp = await page.createCDPSession();
    const dir = join(tmp, 'descargas');
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    await page.goto(`${url}#/settings`); await settle();
    await page.evaluate(() => { (navigator as { canShare?: unknown }).canShare = undefined; }); // headless: descarga, no hoja de compartir
    await clickText('button', 'Exportar');
    await new Promise((r) => setTimeout(r, 1000));
    const file = readdirSync(dir).find((f) => f.endsWith('.json'))!;
    expect(file).toBeTruthy();

    await page.select('#import-mode', 'replace');
    await (await page.$('input[type=file]'))!.uploadFile(join(dir, file));
    await new Promise((r) => setTimeout(r, 1000));
    await page.goto(url); await settle();
    expect((await page.$$('.card')).length).toBe(3);
    await page.goto(hyroxUrl); await settle();
    expect(await durations()).toEqual(['1', '18', '40', '', '4', '10']);
    await expect.poll(setRows).toEqual([['1 152 0,05 2:05', '2 152 0,05 2:05']]);
  });

  test('sin conexión la app sigue abriendo', async () => {
    await page.goto(url); await settle();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.setOfflineMode(true);
    await page.reload({ waitUntil: 'domcontentloaded' }); await settle();
    expect(await text()).toContain('Nueva sesión');
    await page.setOfflineMode(false);
  });

  test('sin errores en consola en todo el recorrido', () => {
    expect(errors).toEqual([]);
  });
});
