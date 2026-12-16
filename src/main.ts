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

/** Guarda un texto al hacer una pausa al escribir y al salir del campo, sin redibujar (no se pierde el cursor). */
function autosave(save: (v: string | undefined) => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = (e: Event) => {
    clearTimeout(timer);
    save((e.target as HTMLInputElement).value.trim() || undefined).catch((err) => alert((err as Error).message));
  };
  return { oninput: (e: Event) => { clearTimeout(timer); timer = setTimeout(() => run(e), 700); }, onchange: run };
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
  [s.reps != null && `${fmtNum(s.reps)} reps`, s.weight != null && `${fmtNum(s.weight)} ${unit}`].filter(Boolean).join(' · ') || '—';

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
      id: 'session-notes', rows: 2, ...autosave((notes) => db.patchSession(id, { notes })),
    }, s.notes ?? ''),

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
  const unit = se.weightUnit;
  const addSet = async (v: db.SetInput) => {
    const set = await db.addSet(se.id, v);
    showToast(`Serie ${sets.length + 1} agregada`, () => db.deleteSet(set));
  };
  return h('section', { class: 'block' },
    h('div', { class: 'block-head' },
      h('h2', {}, h('a', { href: `#/exercises/${exercise.id}` }, exercise.name)),
      h('div', { class: 'seg', role: 'group', 'aria-label': `Unidad de ${exercise.name}` },
        ...(['kg', 'lb'] as const).map((u) => h('button', {
          type: 'button', 'aria-pressed': String(u === unit),
          onclick: () => u !== unit && act(() => db.patchSessionExercise(se.id, { weightUnit: u }))(),
        }, u))),
      h('button', {
        class: 'icon quiet', 'aria-label': `Quitar ${exercise.name} de la sesión`,
        onclick: act(async () => {
          if (sets.length && !confirm(`¿Quitar ${exercise.name} y sus ${plural(sets.length, 'serie', 'series')}?`)) return;
          await db.removeSessionExercise(se);
        }),
      }, '✕'),
    ),
    h('input', {
      class: 'block-notes', type: 'text', placeholder: 'Notas del ejercicio (RX, tiempo, banda…)',
      'aria-label': `Notas de ${exercise.name}`, value: se.notes ?? '',
      ...autosave((notes) => db.patchSessionExercise(se.id, { notes })),
    }),
    h('div', { class: 'set-table' },
      h('div', { class: 'set-row set-head', 'aria-hidden': 'true' },
        h('span', {}, 'Serie'), h('span', {}, 'Reps'), h('span', {}, `Peso (${unit})`), h('span', {}, 'PB'), h('span', {})),
      ...sets.map((set, i) => set.id === editingSetId
        ? setRowForm({
            n: i + 1, unit, value: set,
            onSubmit: async (v) => { await db.updateSet(set, v); editingSetId = undefined; },
            onCancel: () => { editingSetId = undefined; render(); },
            // Sin confirmación: el aviso ofrece Deshacer.
            onDelete: act(async () => {
              await db.deleteSet(set);
              editingSetId = undefined;
              showToast(`Serie ${i + 1} borrada`, () => db.restoreSet(set));
            }),
          })
        : setRowView(set, i + 1, unit)),
      setRowForm({ n: sets.length + 1, unit, repeat: sets.at(-1), onSubmit: (v) => addSet(v), focusKey: se.id }),
    ),
  );
}

const setRowView = (set: db.ExerciseSet, n: number, unit: db.WeightUnit) =>
  h('div', { class: `set-row${set.isPersonalBest ? ' pb' : ''}` },
    h('span', { class: 'set-n' }, String(n)),
    h('span', {}, set.reps != null ? fmtNum(set.reps) : '—'),
    h('span', {}, set.weight != null ? fmtNum(set.weight) : '—'),
    h('span', {}, set.isPersonalBest && h('span', { class: 'badge' }, 'PB')),
    h('button', {
      class: 'icon quiet', type: 'button', 'aria-label': `Editar serie ${n}`,
      onclick: () => { editingSetId = set.id; render(`[data-focus="edit-${set.id}"]`); },
    }, '✎'),
    set.notes && h('small', { class: 'set-note' }, set.notes),
  );

interface SetRowFormOptions {
  n: number;
  unit: db.WeightUnit;
  value?: db.ExerciseSet; // editar: valores reales
  repeat?: db.ExerciseSet; // agregar: la serie anterior, para «Repetir» explícito
  onSubmit: (v: db.SetInput) => Promise<unknown>;
  onCancel?: () => void;
  onDelete?: () => void;
  focusKey?: string;
}

function setRowForm({ n, unit, value, repeat, onSubmit, onCancel, onDelete, focusKey }: SetRowFormOptions) {
  const num = (v?: number) => (v != null ? fmtNum(v) : '');
  const reps = h('input', {
    type: 'text', inputmode: 'numeric', 'aria-label': `Reps serie ${n}`,
    'data-focus': value ? `edit-${value.id}` : focusKey, value: num(value?.reps),
  });
  const weight = h('input', { type: 'text', inputmode: 'decimal', 'aria-label': `Peso serie ${n} (${unit})`, value: num(value?.weight) });
  const pb = h('input', { type: 'checkbox', 'aria-label': `PB serie ${n}`, checked: value?.isPersonalBest });
  const notes = h('input', { class: 'set-note', type: 'text', 'aria-label': `Nota serie ${n}`, placeholder: 'Nota (opcional)', value: value?.notes ?? '' });
  const submit = h('button', { class: 'primary', type: 'submit', 'aria-label': `${value ? 'Guardar' : 'Agregar'} serie ${n}` },
    value ? 'Guardar' : 'Agregar');
  // Agregar se activa recién cuando hay algo escrito: nada se agrega por tocar un botón sin querer.
  const sync = () => { submit.disabled = !value && !reps.value.trim() && !weight.value.trim(); };
  reps.addEventListener('input', sync);
  weight.addEventListener('input', sync);
  sync();
  const focus = focusKey && `[data-focus="${focusKey}"]`;
  return h('form', {
    class: `set-row ${value ? 'editing' : 'adding'}`,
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
    h('span', { class: 'set-n' }, String(n)),
    reps,
    weight,
    h('label', { class: 'pb-check' }, pb),
    notes,
    h('div', { class: 'set-actions' },
      repeat
        ? h('button', {
            type: 'button', class: 'link',
            onclick: act(() => onSubmit({ reps: repeat.reps, weight: repeat.weight, isPersonalBest: false }), focus),
          }, `Repetir ${[repeat.reps != null && fmtNum(repeat.reps), repeat.weight != null && `${fmtNum(repeat.weight)} ${unit}`].filter(Boolean).join(' × ')}`)
        : onDelete ? h('button', { type: 'button', class: 'link danger', onclick: onDelete }, 'Borrar serie') : h('span', {}),
      h('span', { class: 'row' },
        onCancel && h('button', { type: 'button', class: 'link', onclick: onCancel }, 'Cancelar'),
        submit,
      ),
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
      h('strong', {}, setText(lastPb.set, lastPb.entry.sessionExercise.weightUnit)),
      h('small', {}, fmtDate(lastPb.entry.session.date))),
    weightChart(history),
    ...(history.length
      ? history.map(({ session, sessionExercise: se, sets }) => h('section', { class: 'block' },
          h('h2', {}, h('a', { href: `#/sessions/${session.id}` }, fmtDate(session.date))),
          se.notes && h('p', { class: 'muted' }, se.notes),
          h('div', { class: 'set-table readonly' },
            h('div', { class: 'set-row set-head', 'aria-hidden': 'true' },
              h('span', {}, 'Serie'), h('span', {}, 'Reps'), h('span', {}, `Peso (${se.weightUnit})`), h('span', {}, 'PB')),
            ...sets.map((s, i) => h('div', { class: `set-row${s.isPersonalBest ? ' pb' : ''}` },
              h('span', { class: 'set-n' }, String(i + 1)),
              h('span', {}, s.reps != null ? fmtNum(s.reps) : '—'),
              h('span', {}, s.weight != null ? fmtNum(s.weight) : '—'),
              h('span', {}, s.isPersonalBest && h('span', { class: 'badge' }, 'PB')),
              s.notes && h('small', { class: 'set-note' }, s.notes)))),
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
addEventListener('hashchange', () => {
  editingSetId = undefined; // salir de una vista cierra la edición en curso
  render().then(() => scrollTo(0, 0));
});
render();
