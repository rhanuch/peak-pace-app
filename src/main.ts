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
    // El valor de retorno se descarta: un handler on* que devuelve false cancela la acción del navegador
    // (p. ej. `() => cond && hacer()` impedía que «Listo» cerrara el <dialog>).
    if (typeof v === 'function') (el as unknown as Props)[k] = (e: Event) => { v(e); };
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

// Hoja «Instalar app». Contenido fijo: seguro como markup.
const installSheet = h('dialog', { class: 'sheet', 'aria-labelledby': 'install-title' });
const shareIcon = '<svg class="glyph" viewBox="0 0 24 24" aria-label="Compartir"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M7 11H5v10h14V11h-2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
installSheet.innerHTML = `
  <h2 id="install-title">Instalar Peak Pace</h2>
  <p class="muted">Queda en tu pantalla de inicio: se abre a pantalla completa, funciona sin conexión y el navegador no borra tus datos.</p>
  <section><h3>iPhone · Safari</h3>
    <ol><li>Toca Compartir ${shareIcon}</li><li>Elige «Agregar a inicio»</li><li>Toca «Agregar»</li></ol></section>
  <section><h3>Android · Chrome</h3>
    <ol><li>Abre el menú <span class="glyph">⋮</span></li><li>Toca «Instalar app»</li></ol></section>
  <form method="dialog"><button class="primary wide">Listo</button></form>`;
installSheet.onclick = (e) => { if (e.target === installSheet) installSheet.close(); };
document.body.append(installSheet);

// Aviso inferior: «Guardado» tras cada escritura (db.write emite SAVED), o «… · Deshacer» tras agregar/borrar.
const toast = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
document.body.append(toast);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const hideToast = () => toast.classList.remove('show');
function showToast(message: string, undo?: () => Promise<unknown>) {
  clearTimeout(toastTimer);
  toast.className = `toast show${undo ? '' : ' quiet'}`;
  toast.replaceChildren(h('span', {}, undo ? message : `✓ ${message}`));
  if (undo) toast.append(h('button', { type: 'button', class: 'link', onclick: () => { hideToast(); act(undo)(); } }, 'Deshacer'));
  toastTimer = setTimeout(hideToast, undo ? 5000 : 1500);
}
addEventListener(db.SAVED, () => {
  if (!(toast.classList.contains('show') && toast.querySelector('button'))) showToast('Guardado'); // no tapa un «Deshacer»
});

/** Guarda al hacer una pausa al escribir y al salir del campo, sin redibujar (no se pierde el cursor).
 *  Va en el campo o en un contenedor: input y change suben desde los campos de adentro. */
function autosave(save: (e: Event) => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = (e: Event) => {
    clearTimeout(timer);
    save(e).catch((err) => alert((err as Error).message));
  };
  return { oninput: (e: Event) => { clearTimeout(timer); timer = setTimeout(() => run(e), 700); }, onchange: run };
}
const textOf = (e: Event) => (e.target as HTMLInputElement).value.trim() || undefined;

// Secciones opcionales (<details>): cerradas hasta que se usan; siguen abiertas tras redibujar.
const openSections = new Set<string>();
const optional = (key: string, summary: string, filled: boolean, ...content: Child[]) =>
  h('details', {
    class: 'optional', open: filled || openSections.has(key),
    ontoggle: (e: Event) => ((e.target as HTMLDetailsElement).open ? openSections.add(key) : openSections.delete(key)),
  }, h('summary', {}, summary), ...content);

/** Duración en h, min y s; se guarda en segundos (vacío = sin tiempo). */
function durationField(label: string, seconds: number | undefined, save: (s: number | undefined) => Promise<unknown>) {
  const t = seconds ?? 0;
  const parts = ([['h', Math.floor(t / 3600)], ['min', Math.floor((t % 3600) / 60)], ['s', Math.round((t % 60) * 10) / 10]] as const).map(([unit, v]) =>
    h('label', { class: 'duration-part' },
      h('input', { type: 'text', inputmode: 'numeric', 'aria-label': `${label}: ${unit}`, value: seconds != null && (v || unit !== 'h') ? fmtNum(v) : '' }),
      unit));
  const read = () => {
    const vs = parts.map((p) => parseNum(p.querySelector('input')!.value, label));
    return vs.every((v) => v == null) ? undefined : Math.round(vs.reduce<number>((acc, v) => acc * 60 + (v ?? 0), 0) * 10) / 10;
  };
  return h('div', { class: 'duration', role: 'group', 'aria-label': label, ...autosave(() => save(read())) }, ...parts);
}

/** Selector segmentado (kg/lb, m/km/mi). */
const seg = <T extends string>(label: string, options: readonly T[], current: T, pick: (v: T) => Promise<unknown>) =>
  h('div', { class: 'seg', role: 'group', 'aria-label': label },
    ...options.map((o) => h('button', { type: 'button', 'aria-pressed': String(o === current), onclick: () => o !== current && act(() => pick(o))() }, o)));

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
const pad = (n: number) => String(n).padStart(2, '0');
/** Segundos (con décimas) → «1:32», «1:45,3», «1:02:15». */
const fmtDuration = (t: number) => {
  const tenths = Math.round(t * 10), s = Math.floor(tenths / 10), d = tenths % 10;
  const sec = `${pad(s % 60)}${d ? `,${d}` : ''}`;
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${sec}` : `${Math.floor(s / 60)}:${sec}`;
};

/** Tiempo de una serie en un solo campo: «1:32», «1:45,3» (décimas, como un split de remo) o solo dígitos como un
 *  cronómetro («132» = 1:32). «:» separa h:min:s; «,» o «.» solo marcan las décimas de los segundos. */
function parseDuration(raw: string, field: string) {
  const s = raw.trim();
  if (!s) return undefined;
  const parts = /^\d+$/.test(s) ? [s.slice(0, -4), s.slice(-4, -2), s.slice(-2)] : s.split(':');
  const ok = parts.length <= 3 && parts.every((p, i) => (i === parts.length - 1 ? /^\d*([.,]\d+)?$/ : /^\d*$/).test(p));
  if (!ok) throw new Error(`${field}: escribe minutos:segundos, por ejemplo 1:30 o 1:45,3`);
  const t = parts.reduce((acc, p) => acc * 60 + Number(p.replace(',', '.') || 0), 0);
  return Math.round(t * 10) / 10; // ponytail: décimas como máximo; centésimas si alguien las pide
}

const MEASURE_NAME: Record<db.Measure, string> = { reps: 'Reps', weight: 'Peso', distance: 'Distancia', time: 'Tiempo', calories: 'Calorías' };
const measureUnit = (m: db.Measure, se: db.SessionExercise) =>
  ({ reps: 'reps', weight: se.weightUnit, distance: se.distanceUnit, time: '', calories: 'cal' })[m];
const measureHead = (m: db.Measure, se: db.SessionExercise) =>
  ({ reps: 'Reps', weight: `Peso (${se.weightUnit})`, distance: `Dist. (${se.distanceUnit})`, time: 'Tiempo', calories: 'Cal' })[m];
const valueOf = (s: db.SetInput, m: db.Measure) => s[db.MEASURE_FIELD[m]];
const cellText = (s: db.SetInput, m: db.Measure) => {
  const v = valueOf(s, m);
  return v == null ? '—' : m === 'time' ? fmtDuration(v) : fmtNum(v);
};
/** «20 reps · 9 kg», «50 m · 1:32». */
const setText = (s: db.SetInput, se: db.SessionExercise) =>
  se.measures.flatMap((m) => {
    const v = valueOf(s, m);
    return v == null ? [] : [m === 'time' ? fmtDuration(v) : `${fmtNum(v)} ${measureUnit(m, se)}`];
  }).join(' · ') || '—';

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
    // Sin redibujar: write() es transaccional (nada cambió) y así no se pierde lo que la persona escribió.
    alert((e as Error).message);
    return;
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
    h('footer', {},
      !isInstalled && h('button', { class: 'link', type: 'button', onclick: () => installSheet.showModal() }, 'Instalar app'),
      !isInstalled && h('span', { 'aria-hidden': 'true' }, '·'),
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
  const save = (patch: Parameters<typeof db.patchSession>[1]) => act(() => db.patchSession(id, patch))();
  const addExercise = (name: string) =>
    act(async () => db.addSessionExercise(id, (await db.findOrCreateExercise(name)).id), '#add-exercise')();

  const photoPicker = (label: string, capture: boolean) =>
    h('label', { class: 'button' }, label,
      h('input', {
        type: 'file', accept: 'image/*', capture: capture && 'environment', class: 'visually-hidden',
        onchange: (e: Event) => {
          const f = (e.target as HTMLInputElement).files?.[0];
          if (f) act(async () => db.patchSession(id, { photo: await compressPhoto(f) }))();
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
        photoPicker(s.photo ? 'Otra foto' : 'Cámara', true),
        photoPicker('Galería', false),
        s.photo && h('button', { class: 'danger', onclick: () => confirm('¿Quitar la foto?') && save({ photo: undefined }) }, 'Quitar'),
      ),
      suggestions.length > 0 && h('div', { class: 'chips', 'aria-label': 'Sugerencias desde la foto' },
        ...suggestions.map((name) => h('button', { type: 'button', onclick: () => addExercise(name) }, `+ ${name}`))),
    ),

    h('label', { for: 'session-notes' }, 'Notas'),
    h('textarea', {
      id: 'session-notes', rows: 2, ...autosave((e) => db.patchSession(id, { notes: textOf(e) })),
    }, s.notes ?? ''),
    optional(`session-time-${id}`, 'Tiempo total', s.durationSeconds != null,
      durationField('Tiempo total', s.durationSeconds, (durationSeconds) => db.patchSession(id, { durationSeconds }))),

    ...blocks.map(blockView),
    exercisePicker(exercises, addExercise),

    // Todo se guarda solo; este botón solo cierra la sesión y vuelve al inicio.
    h('a', { href: '#/', class: 'button wide' }, 'Terminar sesión'),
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
  const patch = (p: Parameters<typeof db.patchSessionExercise>[1]) => db.patchSessionExercise(se.id, p);
  const addSet = async (v: db.SetInput) => {
    const set = await db.addSet(se.id, v);
    showToast(`Serie ${sets.length + 1} agregada`, () => db.deleteSet(set));
  };
  const has = (m: db.Measure) => se.measures.includes(m);
  const full = se.measures.length >= db.MAX_MEASURES;
  return h('section', { class: 'block' },
    // Con dos selectores de unidad no caben junto al título: bajan a su propia línea y el ✕ se queda arriba.
    h('div', { class: `block-head${has('weight') && has('distance') ? ' wide-units' : ''}` },
      h('h2', {}, h('a', { href: `#/exercises/${exercise.id}` }, exercise.name)),
      h('div', { class: 'units' },
        has('weight') && seg(`Unidad de peso de ${exercise.name}`, ['kg', 'lb'] as const, se.weightUnit, (weightUnit) => patch({ weightUnit })),
        has('distance') && seg(`Unidad de distancia de ${exercise.name}`, ['m', 'km', 'mi'] as const, se.distanceUnit, (distanceUnit) => patch({ distanceUnit }))),
      h('button', {
        class: 'icon quiet', 'aria-label': `Quitar ${exercise.name} de la sesión`,
        onclick: act(async () => {
          if (sets.length && !confirm(`¿Quitar ${exercise.name} y sus ${plural(sets.length, 'serie', 'series')}?`)) return;
          await db.removeSessionExercise(se);
        }),
      }, '✕'),
    ),
    h('input', {
      class: 'block-notes', type: 'text', placeholder: 'Notas del ejercicio (RX, banda…)',
      'aria-label': `Notas de ${exercise.name}`, value: se.notes ?? '',
      ...autosave((e) => patch({ notes: textOf(e) })),
    }),
    h('div', { class: 'block-options' },
      optional(`measures-${se.id}`, 'Medidas', false,
        h('div', { class: 'chips', role: 'group', 'aria-label': `Medidas de ${exercise.name} (hasta ${db.MAX_MEASURES})` },
          ...db.MEASURES.map((m) => h('button', {
            type: 'button', 'aria-pressed': String(has(m)),
            // Siempre queda al menos una; como máximo MAX_MEASURES para que la fila quepa.
            disabled: has(m) ? se.measures.length === 1 : full,
            onclick: act(() => patch({ measures: has(m) ? se.measures.filter((x) => x !== m) : [...se.measures, m] })),
          }, MEASURE_NAME[m])))),
      optional(`time-${se.id}`, 'Tiempo del bloque', se.durationSeconds != null,
        durationField(`Tiempo de ${exercise.name}`, se.durationSeconds, (durationSeconds) => patch({ durationSeconds }))),
    ),
    h('div', { class: `set-table m${se.measures.length}` },
      setHead(se),
      ...sets.map((set, i) => set.id === editingSetId
        ? setRowForm({
            n: i + 1, se, value: set,
            onSubmit: async (v) => { await db.updateSet(set, v); editingSetId = undefined; },
            onCancel: () => { editingSetId = undefined; render(); },
            // Sin confirmación: el aviso ofrece Deshacer.
            onDelete: act(async () => {
              await db.deleteSet(set);
              editingSetId = undefined;
              showToast(`Serie ${i + 1} borrada`, () => db.restoreSet(set));
            }),
          })
        : setRowView(set, i + 1, se, true)),
      setRowForm({ n: sets.length + 1, se, repeat: sets.at(-1), onSubmit: (v) => addSet(v), focusKey: se.id }),
    ),
  );
}

const setHead = (se: db.SessionExercise) =>
  h('div', { class: 'set-row set-head', 'aria-hidden': 'true' },
    h('span', {}, 'Serie'), ...se.measures.map((m) => h('span', {}, measureHead(m, se))), h('span', {}));

/** Fila de una serie; el PB va junto al número y pinta la fila. */
const setRowView = (set: db.ExerciseSet, n: number, se: db.SessionExercise, editable: boolean) =>
  h('div', { class: `set-row${set.isPersonalBest ? ' pb' : ''}` },
    h('span', { class: 'set-n' }, String(n), set.isPersonalBest && h('span', { class: 'badge' }, 'PB')),
    ...se.measures.map((m) => h('span', {}, cellText(set, m))),
    editable
      ? h('button', {
          class: 'icon quiet', type: 'button', 'aria-label': `Editar serie ${n}`,
          onclick: () => { editingSetId = set.id; render(`[data-focus="edit-${set.id}"]`); },
        }, '✎')
      : h('span', {}),
    set.notes && h('small', { class: 'set-note' }, set.notes),
  );

interface SetRowFormOptions {
  n: number;
  se: db.SessionExercise;
  value?: db.ExerciseSet; // editar: valores reales
  repeat?: db.ExerciseSet; // agregar: la serie anterior, para «Repetir» explícito
  onSubmit: (v: db.SetInput) => Promise<unknown>;
  onCancel?: () => void;
  onDelete?: () => void;
  focusKey?: string;
}

function setRowForm({ n, se, value, repeat, onSubmit, onCancel, onDelete, focusKey }: SetRowFormOptions) {
  const fields = se.measures.map((m, i) => {
    const v = value && valueOf(value, m);
    return [m, h('input', {
      type: 'text', inputmode: m === 'weight' || m === 'distance' ? 'decimal' : 'numeric',
      'aria-label': `${MEASURE_NAME[m]} serie ${n}${measureUnit(m, se) && m !== 'reps' ? ` (${measureUnit(m, se)})` : ''}`,
      placeholder: m === 'time' ? 'm:ss' : undefined,
      'data-focus': i === 0 ? (value ? `edit-${value.id}` : focusKey) : undefined,
      value: v == null ? '' : m === 'time' ? fmtDuration(v) : fmtNum(v),
    })] as const;
  });
  // PB como botón con la forma de la insignia, en la columna de la derecha (donde las filas guardadas tienen ✎).
  let isPb = value?.isPersonalBest ?? false;
  const pb = h('button', {
    type: 'button', class: 'pb-toggle', 'aria-label': `PB serie ${n}`, 'aria-pressed': String(isPb),
    onclick: () => { isPb = !isPb; pb.setAttribute('aria-pressed', String(isPb)); },
  }, 'PB');
  const notes = h('input', { class: 'set-note', type: 'text', 'aria-label': `Nota serie ${n}`, placeholder: 'Nota', value: value?.notes ?? '' });
  const submit = h('button', { class: 'primary', type: 'submit', 'aria-label': `${value ? 'Guardar' : 'Agregar'} serie ${n}` },
    value ? 'Guardar' : 'Agregar');
  // Agregar se activa recién cuando hay algo escrito: nada se agrega por tocar un botón sin querer.
  const sync = () => { submit.disabled = !value && fields.every(([, f]) => !f.value.trim()); };
  for (const [, f] of fields) f.addEventListener('input', sync);
  sync();
  const focus = focusKey && `[data-focus="${focusKey}"]`;
  // Solo se escriben las medidas visibles: lo guardado en otras medidas se conserva.
  const only = (src: db.SetInput) => Object.fromEntries(se.measures.map((m) => [db.MEASURE_FIELD[m], valueOf(src, m)]));
  return h('form', {
    class: `set-row ${value ? 'editing' : 'adding'}`,
    onsubmit: (e: Event) => {
      e.preventDefault();
      act(() => {
        const input: db.SetInput = { isPersonalBest: isPb, notes: notes.value.trim() || undefined };
        for (const [m, f] of fields)
          (input as Record<string, unknown>)[db.MEASURE_FIELD[m]] = m === 'time' ? parseDuration(f.value, 'Tiempo') : parseNum(f.value, MEASURE_NAME[m]);
        return onSubmit({ ...value, ...input });
      }, focus)();
    },
  },
    h('span', { class: 'set-n' }, String(n)),
    ...fields.map(([, f]) => f),
    pb,
    h('div', { class: 'set-extra' }, notes, submit),
    (repeat || onCancel) && h('div', { class: 'set-actions' },
      repeat
        ? h('button', {
            type: 'button', class: 'link',
            onclick: act(() => onSubmit({ ...only(repeat), isPersonalBest: false }), focus),
          }, `Repetir ${setText(repeat, se)}`)
        : onDelete && h('button', { type: 'button', class: 'link danger', onclick: onDelete }, 'Borrar serie'),
      onCancel && h('button', { type: 'button', class: 'link', onclick: onCancel }, 'Cancelar'),
    ),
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
      h('strong', {}, setText(lastPb.set, lastPb.entry.sessionExercise)),
      h('small', {}, fmtDate(lastPb.entry.session.date))),
    measureChart(history),
    ...(history.length
      ? history.map(({ session, sessionExercise: se, sets }) => h('section', { class: 'block' },
          h('h2', {}, h('a', { href: `#/sessions/${session.id}` }, fmtDate(session.date))),
          se.durationSeconds != null && h('p', { class: 'muted' }, `Tiempo: ${fmtDuration(se.durationSeconds)}`),
          se.notes && h('p', { class: 'muted' }, se.notes),
          h('div', { class: `set-table m${se.measures.length}` },
            setHead(se), ...sets.map((s, i) => setRowView(s, i + 1, se, false))),
        ))
      : [h('p', { class: 'empty' }, 'Sin series todavía.')]),
  );
}

/** Mejor valor por sesión de la medida principal de la vez más reciente: el mayor, o el menor si es tiempo.
 *  Peso y distancia se pasan a kg y m solo para graficar. */
const TO_BASE: Record<string, number> = { kg: 1, lb: 0.45359237, m: 1, km: 1000, mi: 1609.344 };
const CHART_CAPTION: Record<db.Measure, string> = {
  reps: 'Reps máximas por sesión', weight: 'Peso máximo por sesión (kg)', distance: 'Distancia máxima por sesión (m)',
  time: 'Mejor tiempo por sesión', calories: 'Calorías máximas por sesión',
};
// ponytail: prioridad fija (Hyrox → tiempo, fuerza → peso); un selector de medida si alguien quiere otra.
const CHART_PRIORITY: db.Measure[] = ['time', 'weight', 'distance', 'calories', 'reps'];
function measureChart(history: db.HistoryEntry[]) {
  const m = CHART_PRIORITY.find((x) => history[0]?.sessionExercise.measures.includes(x));
  if (!m) return null;
  const pts = history.flatMap(({ session, sessionExercise: se, sets }) => {
    const vs = sets.map((s) => valueOf(s, m)).filter((v): v is number => v != null);
    if (!vs.length) return [];
    const factor = m === 'weight' ? TO_BASE[se.weightUnit] : m === 'distance' ? TO_BASE[se.distanceUnit] : 1;
    const [y, mo, d] = session.date.split('-').map(Number);
    return [{ t: Date.UTC(y, mo - 1, d), v: (m === 'time' ? Math.min(...vs) : Math.max(...vs)) * factor, date: session.date }];
  }).reverse();
  if (pts.length < 2) return null;
  const W = 320, H = 140, P = 28;
  const [t0, t1] = [pts[0].t, pts.at(-1)!.t];
  const vs = pts.map((p) => p.v);
  const [lo, hi] = [Math.min(...vs), Math.max(...vs)];
  const label = (v: number) => (m === 'time' ? fmtDuration(Math.round(v)) : `${fmtNum(v)} ${{ reps: 'reps', weight: 'kg', distance: 'm', calories: 'cal' }[m]}`);
  const x = (t: number) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (v: number) => H - P - ((v - lo) / (hi - lo || 1)) * (H - 2 * P);
  const xy = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`);
  const fig = h('figure', { class: 'chart' });
  // Solo números, fechas validadas y textos fijos: seguro como markup.
  fig.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${CHART_CAPTION[m]}">
    <polyline points="${xy.join(' ')}" />
    ${xy.map((p) => `<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" />`).join('')}
    <text x="${P}" y="12">${label(hi)}</text><text x="${P}" y="${H - P + 14}">${label(lo)}</text>
    <text x="${P}" y="${H - 2}">${fmtDate(pts[0].date)}</text>
    <text x="${W - P}" y="${H - 2}" text-anchor="end">${fmtDate(pts.at(-1)!.date)}</text>
  </svg><figcaption>${CHART_CAPTION[m]}</figcaption>`;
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
addEventListener('hashchange', () => {
  editingSetId = undefined; // salir de una vista cierra la edición en curso
  render().then(() => scrollTo(0, 0));
});
render();
