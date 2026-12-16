import './style.css';
import * as db from './db';
import { compressPhoto, suggestExercisesFromPhoto } from './photo';
import { exportBackup, importBackup, parseBackup } from './backup';

// ── DOM mínimo ──────────────────────────────────────────────────────────────

type Child = Node | string | false | null | undefined;
type Props = Record<string, unknown>;

/** Crea un elemento. Las funciones on* van como propiedad; true → atributo vacío; lo demás, como atributo. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (typeof v === 'function') (el as unknown as Props)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(...children.filter((c): c is Node | string => c != null && c !== false));
  return el;
}

const app = document.getElementById('app')!;
let cleanups: (() => void)[] = [];
const onLeave = (f: () => void) => cleanups.push(f);

const objectUrl = (b: Blob) => {
  const url = URL.createObjectURL(b);
  onLeave(() => URL.revokeObjectURL(url));
  return url;
};

const lazyBlobs = new WeakMap<Element, Blob>();
const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const img = e.target as HTMLImageElement;
      img.src = objectUrl(lazyBlobs.get(img)!);
      io.unobserve(img);
    }
  },
  { rootMargin: '200px' },
);
function lazyImg(blob: Blob, cls: string) {
  const img = h('img', { alt: '', class: cls });
  lazyBlobs.set(img, blob);
  io.observe(img);
  onLeave(() => io.unobserve(img));
  return img;
}

const photoDialog = h('dialog', { class: 'photo-dialog', 'aria-label': 'Foto de la sesión' });
photoDialog.onclick = () => photoDialog.close();
document.body.append(photoDialog);
function showPhoto(blob: Blob) {
  photoDialog.replaceChildren(
    h('img', { src: objectUrl(blob), alt: 'Foto de la sesión' }),
    h('button', { class: 'close', type: 'button' }, 'Cerrar'),
  );
  photoDialog.showModal();
}

// ── Formato ─────────────────────────────────────────────────────────────────

const fmtDate = (d: db.LocalDate) => {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};
const fmtNum = (n: number) => n.toLocaleString('es', { maximumFractionDigits: 2 });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const fmtBytes = (b = 0) => (b < 1e6 ? `${fmtNum(b / 1e3)} KB` : `${fmtNum(b / 1e6)} MB`);
const setText = (s: db.SetInput, unit: db.WeightUnit) =>
  [s.reps != null && `${fmtNum(s.reps)} reps`, s.weight != null && `${fmtNum(s.weight)} ${unit}`].filter(Boolean).join(' × ') || '—';

/** Acepta coma decimal (teclado en español). */
function parseNum(raw: string, field: string) {
  const s = raw.trim().replace(',', '.');
  if (!s) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${field}: número inválido`);
  return n;
}

// ── Router ──────────────────────────────────────────────────────────────────

let renderId = 0;
let editingSetId: string | undefined;

async function render(focus?: string) {
  const mine = ++renderId;
  const old = cleanups;
  cleanups = [];
  const current = cleanups;
  let node: Node;
  try {
    node = await route();
  } catch (e) {
    node = h('main', {}, h('p', { class: 'empty' }, `Error: ${(e as Error).message}`));
  }
  if (mine !== renderId) return current.forEach((f) => f());
  old.forEach((f) => f());
  app.replaceChildren(node);
  if (focus) app.querySelector<HTMLElement>(focus)?.focus();
}

function route() {
  const [, section, id] = location.hash.slice(1).split('/');
  if (section === 'sessions' && id) return sessionView(id);
  if (section === 'exercises') return id ? historyView(id) : exercisesView();
  if (section === 'settings') return settingsView();
  return homeView();
}

/** Ejecuta una acción, muestra el error si falla y vuelve a dibujar. */
const act = (fn: () => Promise<unknown>, focus?: string) => async () => {
  try {
    await fn();
  } catch (e) {
    alert((e as Error).message);
  }
  await render(focus);
};

const header = (title: string, back?: string, cls?: string) =>
  h('header', {},
    back ? h('a', { href: back, class: 'back', 'aria-label': 'Volver' }, '‹') : null,
    h('h1', { class: cls }, title),
    h('nav', {}, h('a', { href: '#/exercises' }, 'Ejercicios'), h('a', { href: '#/settings' }, 'Ajustes')),
  );

const notFound = () => h('main', {}, header('No encontrado', '#/'), h('p', { class: 'empty' }, 'Esto ya no existe.'));

// ── Vistas ──────────────────────────────────────────────────────────────────

async function homeView() {
  const list = await db.listSessions();
  return h('main', {},
    header('Peak Pace', undefined, 'brand'),
    h('button', {
      class: 'primary wide',
      onclick: act(async () => { location.hash = `#/sessions/${(await db.createSession()).id}`; }),
    }, '+ Nueva sesión'),
    list.length
      ? h('ul', { class: 'cards' }, ...list.map(({ session: s, exerciseCount }) =>
          h('li', {}, h('a', { href: `#/sessions/${s.id}`, class: 'card' },
            s.photo ? lazyImg(s.photo, 'thumb') : h('span', { class: 'thumb' }),
            h('span', {}, h('strong', {}, fmtDate(s.date)), h('small', {}, plural(exerciseCount, 'ejercicio', 'ejercicios'))),
          ))))
      : h('p', { class: 'empty' }, 'Aún no hay sesiones. Crea la primera.'),
    !isInstalled && h('details', { class: 'install' },
      h('summary', {}, '📲 ¿Cómo instalarla como app?'),
      h('p', {}, h('strong', {}, 'iPhone: '), 'abre esta página en Safari, toca Compartir y luego «Agregar a inicio».'),
      h('p', {}, h('strong', {}, 'Android: '), 'en Chrome, abre el menú ⋮ y toca «Instalar app».'),
      h('p', { class: 'muted' }, 'Así se abre a pantalla completa, funciona sin conexión y el navegador no borra tus datos por inactividad.'),
    ),
    h('footer', {},
      'Hecho por Rodrigo Hanuch · ',
      h('a', { href: 'https://github.com/rhanuch/peak-pace-app', target: '_blank', rel: 'noopener' }, 'Código fuente'),
    ),
  );
}

const isInstalled =
  matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

async function sessionView(id: string) {
  const s = await db.getSession(id);
  if (!s) return notFound();
  const [blocks, exercises, suggestions] = await Promise.all([
    db.getSessionBlocks(id),
    db.listExercises(),
    s.photo ? suggestExercisesFromPhoto(s.photo) : [],
  ]);
  const save = (patch: Partial<db.Session>) => act(() => db.updateSession({ ...s, ...patch }))();
  const addExercise = (name: string) =>
    act(async () => db.addSessionExercise(id, (await db.findOrCreateExercise(name)).id), '#add-exercise')();

  const photoPicker = (label: string, capture: boolean) =>
    h('label', { class: 'button' }, label,
      h('input', {
        type: 'file', accept: 'image/*', capture: capture && 'environment', class: 'visually-hidden',
        onchange: (e: Event) => {
          const f = (e.target as HTMLInputElement).files?.[0];
          if (f) act(async () => db.updateSession({ ...s, photo: await compressPhoto(f) }))();
        },
      }));

  return h('main', {},
    header('Sesión', '#/'),
    h('label', { for: 'session-date' }, 'Fecha'),
    h('input', {
      id: 'session-date', type: 'date', value: s.date, required: true,
      onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value; if (v) save({ date: v }); },
    }),

    h('section', { class: 'photo' },
      s.photo && h('button', { class: 'photo-thumb', type: 'button', 'aria-label': 'Ver foto en grande', onclick: () => showPhoto(s.photo!) },
        h('img', { src: objectUrl(s.photo), alt: 'Foto de la sesión' })),
      h('div', { class: 'row' },
        photoPicker(s.photo ? 'Otra foto' : '📷 Cámara', true),
        photoPicker('Galería', false),
        s.photo && h('button', { class: 'danger', onclick: () => confirm('¿Quitar la foto?') && save({ photo: undefined }) }, 'Quitar'),
      ),
      suggestions.length > 0 && h('div', { class: 'chips', 'aria-label': 'Sugerencias desde la foto' },
        ...suggestions.map((name) => h('button', { type: 'button', onclick: () => addExercise(name) }, `+ ${name}`))),
    ),

    h('label', { for: 'session-notes' }, 'Notas'),
    h('textarea', {
      id: 'session-notes', rows: 2,
      onchange: (e: Event) => save({ notes: (e.target as HTMLTextAreaElement).value.trim() || undefined }),
    }, s.notes ?? ''),

    ...blocks.map(blockView),
    exercisePicker(exercises, addExercise),

    h('button', {
      class: 'danger wide',
      onclick: act(async () => {
        if (!confirm(`¿Eliminar la sesión del ${fmtDate(s.date)} con todos sus ejercicios y series?`)) return;
        await db.deleteSession(id);
        location.hash = '#/';
      }),
    }, 'Eliminar sesión'),
  );
}

function blockView({ sessionExercise: se, exercise, sets }: db.Block) {
  const unit = se.weightUnit;
  const last = sets.at(-1);
  const focus = `[data-focus="${se.id}"]`;
  return h('section', { class: 'block' },
    h('div', { class: 'block-head' },
      h('h2', {}, h('a', { href: `#/exercises/${exercise.id}` }, exercise.name)),
      h('select', {
        'aria-label': `Unidad de ${exercise.name}`,
        onchange: (e: Event) =>
          act(() => db.updateSessionExercise({ ...se, weightUnit: (e.target as HTMLSelectElement).value as db.WeightUnit }))(),
      }, ...(['kg', 'lb'] as const).map((u) => h('option', { value: u, selected: u === unit }, u))),
      h('button', {
        class: 'icon danger', 'aria-label': `Quitar ${exercise.name} de la sesión`,
        onclick: act(async () => {
          if (sets.length && !confirm(`¿Quitar ${exercise.name} y sus ${plural(sets.length, 'serie', 'series')}?`)) return;
          await db.removeSessionExercise(se);
        }),
      }, '✕'),
    ),
    h('input', {
      type: 'text', placeholder: 'Notas (RX, tiempo, con banda…)', 'aria-label': `Notas de ${exercise.name}`,
      value: se.notes ?? '',
      onchange: (e: Event) =>
        act(() => db.updateSessionExercise({ ...se, notes: (e.target as HTMLInputElement).value.trim() || undefined }))(),
    }),
    sets.length > 0 && h('ol', { class: 'sets' }, ...sets.map((set) =>
      set.id === editingSetId
        ? h('li', {}, setForm(set, unit, 'Guardar', async (v) => { await db.updateSet(set, v); editingSetId = undefined; },
            () => { editingSetId = undefined; render(); }))
        : h('li', { class: set.isPersonalBest ? 'pb' : '' },
            h('span', { class: 'grow' }, setText(set, unit), set.isPersonalBest && h('span', { class: 'badge' }, 'PB'),
              set.notes && h('small', {}, set.notes)),
            h('button', { class: 'icon', 'aria-label': 'Editar serie', onclick: () => { editingSetId = set.id; render(); } }, '✎'),
            h('button', {
              class: 'icon danger', 'aria-label': 'Borrar serie',
              onclick: () => confirm('¿Borrar esta serie?') && act(() => db.deleteSet(set))(),
            }, '✕'),
          ))),
    // Precargado con la última serie para encadenar series iguales rápido.
    setForm({ reps: last?.reps, weight: last?.weight, isPersonalBest: false }, unit, '+ Serie',
      (v) => db.addSet(se.id, v), undefined, focus, se.id),
  );
}

let formSeq = 0;
function setForm(
  init: db.SetInput, unit: db.WeightUnit, submitLabel: string,
  onSubmit: (v: db.SetInput) => Promise<unknown>, onCancel?: () => void, focus?: string, focusKey?: string,
) {
  const n = ++formSeq;
  const reps = h('input', { id: `reps-${n}`, type: 'text', inputmode: 'numeric', value: init.reps ?? '', 'data-focus': focusKey });
  const weight = h('input', { id: `weight-${n}`, type: 'text', inputmode: 'decimal', value: init.weight != null ? fmtNum(init.weight) : '' });
  const pb = h('input', { id: `pb-${n}`, type: 'checkbox', checked: init.isPersonalBest });
  const notes = h('input', { id: `notes-${n}`, type: 'text', value: init.notes ?? '', placeholder: 'Notas' });
  return h('form', {
    class: 'set-form',
    onsubmit: (e: Event) => {
      e.preventDefault();
      act(() => onSubmit({
        reps: parseNum(reps.value, 'Reps'),
        weight: parseNum(weight.value, 'Peso'),
        isPersonalBest: pb.checked,
        notes: notes.value.trim() || undefined,
      }), focus)();
    },
  },
    h('label', { for: reps.id }, 'Reps', reps),
    h('label', { for: weight.id }, `Peso (${unit})`, weight),
    h('label', { for: pb.id, class: 'check' }, pb, 'PB'),
    h('label', { for: notes.id, class: 'grow' }, 'Notas', notes),
    h('button', { class: 'primary', type: 'submit' }, submitLabel),
    onCancel && h('button', { type: 'button', onclick: onCancel }, 'Cancelar'),
  );
}

function exercisePicker(exercises: db.Exercise[], onPick: (name: string) => void) {
  const input = h('input', { id: 'add-exercise', type: 'text', autocomplete: 'off', enterkeyhint: 'done', placeholder: 'Buscar o crear…' });
  const list = h('ul', { class: 'suggest' });
  // ponytail: escaneo lineal del catálogo en memoria; usar el índice si el catálogo pasa de miles.
  input.oninput = () => {
    const q = input.value.trim();
    const n = db.normalizeName(q);
    const matches = n ? exercises.filter((e) => e.normalizedName.includes(n)).slice(0, 8) : [];
    const exact = exercises.some((e) => e.normalizedName === n);
    list.replaceChildren(
      ...matches.map((e) => h('li', {}, h('button', { type: 'button', onclick: () => onPick(e.name) }, e.name))),
      ...(n && !exact ? [h('li', {}, h('button', { type: 'button', class: 'create', onclick: () => onPick(q) }, `Crear «${q}»`))] : []),
    );
  };
  return h('form', {
    class: 'picker',
    onsubmit: (e: Event) => { e.preventDefault(); if (input.value.trim()) onPick(input.value); },
  }, h('label', { for: 'add-exercise' }, 'Agregar ejercicio'), input, list);
}

async function exercisesView() {
  const list = await db.listExercises();
  return h('main', {},
    header('Ejercicios', '#/'),
    list.length
      ? h('ul', { class: 'rows' }, ...list.map((e) => h('li', {},
          h('a', { href: `#/exercises/${e.id}`, class: 'grow' }, e.name),
          h('button', {
            class: 'icon', 'aria-label': `Renombrar ${e.name}`,
            onclick: act(async () => {
              const name = prompt('Nuevo nombre', e.name);
              if (name && name.trim() !== e.name) await db.renameExercise(e.id, name);
            }),
          }, '✎'),
          h('button', {
            class: 'icon danger', 'aria-label': `Eliminar ${e.name}`,
            onclick: act(async () => {
              const u = await db.exerciseUsage(e.id);
              const msg = u.sessions
                ? `«${e.name}» aparece en ${plural(u.sessions, 'sesión', 'sesiones')} con ${plural(u.sets, 'serie', 'series')}. Se borrará todo eso. ¿Continuar?`
                : `¿Eliminar «${e.name}»?`;
              if (confirm(msg)) await db.deleteExercise(e.id);
            }),
          }, '✕'),
        )))
      : h('p', { class: 'empty' }, 'Los ejercicios se crean al agregarlos a una sesión.'),
  );
}

async function historyView(id: string) {
  const exercise = await db.getExercise(id);
  if (!exercise) return notFound();
  const history = await db.exerciseHistory(id);

  let lastPb: { entry: db.HistoryEntry; set: db.ExerciseSet } | undefined;
  for (const entry of history) {
    const set = entry.sets.findLast((s) => s.isPersonalBest);
    if (set) { lastPb = { entry, set }; break; }
  }

  return h('main', {},
    header(exercise.name, '#/exercises'),
    lastPb && h('div', { class: 'pb-card' },
      h('span', { class: 'badge' }, 'Último PB'),
      h('strong', {}, setText(lastPb.set, lastPb.entry.sessionExercise.weightUnit)),
      h('small', {}, fmtDate(lastPb.entry.session.date))),
    weightChart(history),
    ...(history.length
      ? history.map(({ session, sessionExercise: se, sets }) => h('section', { class: 'block' },
          h('h2', {}, h('a', { href: `#/sessions/${session.id}` }, fmtDate(session.date))),
          se.notes && h('p', { class: 'muted' }, se.notes),
          h('ol', { class: 'sets' }, ...sets.map((s) => h('li', { class: s.isPersonalBest ? 'pb' : '' },
            h('span', { class: 'grow' }, setText(s, se.weightUnit), s.isPersonalBest && h('span', { class: 'badge' }, 'PB'),
              s.notes && h('small', {}, s.notes))))),
        ))
      : [h('p', { class: 'empty' }, 'Sin series todavía.')]),
  );
}

/** Peso máximo por sesión, en kg (lb se convierte solo para graficar). */
function weightChart(history: db.HistoryEntry[]) {
  const pts = history.flatMap(({ session, sessionExercise: se, sets }) => {
    const ws = sets.map((s) => s.weight).filter((w): w is number => w != null);
    if (!ws.length) return [];
    const [y, m, d] = session.date.split('-').map(Number);
    return [{ t: Date.UTC(y, m - 1, d), kg: Math.max(...ws) * (se.weightUnit === 'lb' ? 0.45359237 : 1), date: session.date }];
  }).reverse();
  if (pts.length < 2) return null;
  const W = 320, H = 140, P = 28;
  const [t0, t1] = [pts[0].t, pts.at(-1)!.t];
  const kgs = pts.map((p) => p.kg);
  const [lo, hi] = [Math.min(...kgs), Math.max(...kgs)];
  const x = (t: number) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (kg: number) => H - P - ((kg - lo) / (hi - lo || 1)) * (H - 2 * P);
  const xy = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.kg).toFixed(1)}`);
  const fig = h('figure', { class: 'chart' });
  // Solo números y fechas validadas: seguro como markup.
  fig.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Peso máximo por sesión en kg">
    <polyline points="${xy.join(' ')}" />
    ${xy.map((p) => `<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" />`).join('')}
    <text x="${P}" y="12">${fmtNum(hi)} kg</text><text x="${P}" y="${H - P + 14}">${fmtNum(lo)} kg</text>
    <text x="${P}" y="${H - 2}">${fmtDate(pts[0].date)}</text>
    <text x="${W - P}" y="${H - 2}" text-anchor="end">${fmtDate(pts.at(-1)!.date)}</text>
  </svg><figcaption>Peso máximo por sesión (kg)</figcaption>`;
  return fig;
}

async function settingsView() {
  const est = await navigator.storage?.estimate?.();
  const persisted = await navigator.storage?.persisted?.();
  const includePhotos = h('input', { id: 'include-photos', type: 'checkbox', checked: true });
  const mode = h('select', { id: 'import-mode' },
    h('option', { value: 'merge' }, 'Combinar con lo existente'),
    h('option', { value: 'replace' }, 'Reemplazar todo'));

  const doExport = act(async () => {
    const blob = await exportBackup(includePhotos.checked);
    const file = new File([blob], `peak-pace-${db.today()}.json`, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      try { return await navigator.share({ files: [file] }); }
      catch (e) { if ((e as Error).name === 'AbortError') return; } // si no, se descarga
    }
    const a = h('a', { href: URL.createObjectURL(file), download: file.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  });

  const onImport = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    act(async () => {
      const data = await parseBackup(await f.text());
      const m = mode.value as 'merge' | 'replace';
      if (m === 'replace' && !confirm('Esto borra todos tus datos actuales y los reemplaza por el respaldo. ¿Continuar?')) return;
      const dropped = await importBackup(data, m);
      alert(`Importado: ${plural(data.sessions.length, 'sesión', 'sesiones')} en el archivo.` +
        (dropped ? ` Se descartaron ${dropped} registros sin sesión o ejercicio.` : ''));
    })();
  };

  return h('main', {},
    header('Ajustes', '#/'),
    h('section', { class: 'block' },
      h('h2', {}, 'Respaldo'),
      h('label', { for: 'include-photos', class: 'check' }, includePhotos, 'Incluir fotos (archivo más pesado)'),
      h('button', { class: 'primary wide', onclick: doExport }, 'Exportar'),
      h('label', { for: 'import-mode' }, 'Al importar'),
      mode,
      h('label', { class: 'button wide' }, 'Importar archivo…',
        h('input', { type: 'file', accept: 'application/json,.json', class: 'visually-hidden', onchange: onImport })),
    ),
    h('section', { class: 'block' },
      h('h2', {}, 'Almacenamiento'),
      h('p', {}, est ? `${fmtBytes(est.usage)} usados de ${fmtBytes(est.quota)} disponibles.` : 'No disponible en este navegador.'),
      h('p', {}, `Almacenamiento persistente: ${persisted ? 'sí' : 'no'}.`),
      h('p', { class: 'muted' },
        'Tus datos viven solo en este dispositivo: exporta un respaldo de vez en cuando.'),
    ),
  );
}

// ── Arranque ────────────────────────────────────────────────────────────────

navigator.storage?.persist?.();
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('./sw.js');
addEventListener('hashchange', () => render().then(() => scrollTo(0, 0)));
render();
