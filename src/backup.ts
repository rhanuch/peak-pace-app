import { DEFAULT_MEASURES, db, normalizeMeasures, normalizeName, write, STORES, type Exercise, type ExerciseSet, type Session, type SessionExercise } from './db';

export interface Data {
  exercises: Exercise[];
  sessions: Session[];
  sessionExercises: SessionExercise[];
  exerciseSets: ExerciseSet[];
}

export interface Backup extends Omit<Data, 'sessions'> {
  app: 'peak-pace';
  schemaVersion: 2;
  exportedAt: string;
  sessions: (Omit<Session, 'photo'> & { photo?: string })[];
}

const blobToDataUrl = (b: Blob) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as string);
    r.onerror = () => fail(r.error);
    r.readAsDataURL(b);
  });

export async function exportBackup(includePhotos: boolean): Promise<Blob> {
  const d = await db();
  const [exercises, sessions, sessionExercises, exerciseSets] = await Promise.all(STORES.map((s) => d.getAll(s))) as
    [Exercise[], Session[], SessionExercise[], ExerciseSet[]];
  const backup: Backup = {
    app: 'peak-pace',
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    exercises,
    sessions: await Promise.all(
      sessions.map(async ({ photo, ...s }) => (includePhotos && photo ? { ...s, photo: await blobToDataUrl(photo) } : s)),
    ),
    sessionExercises,
    exerciseSets,
  };
  return new Blob([JSON.stringify(backup)], { type: 'application/json' }); // Date → ISO 8601 UTC vía toJSON
}

// ── Validación del archivo (entrada no confiable) ───────────────────────────

const fail = (msg: string): never => { throw new Error(`Archivo inválido: ${msg}`); };
const str = (v: unknown, f: string) => (typeof v === 'string' && v ? v : fail(f));
const optStr = (v: unknown, f: string) => (v == null ? undefined : typeof v === 'string' ? v : fail(f));
const optNum = (v: unknown, f: string) => (v == null ? undefined : typeof v === 'number' && Number.isFinite(v) ? v : fail(f));
const num = (v: unknown, f: string) => optNum(v, f) ?? fail(f);
const optSeconds = (v: unknown, f: string) => { const n = optNum(v, f); return n != null && n < 0 ? fail(f) : n; };
const date = (v: unknown, f: string) => {
  const d = new Date(str(v, f));
  return Number.isNaN(d.getTime()) ? fail(f) : d;
};
const measures = (v: unknown) => {
  try { return Array.isArray(v) && v.every((m) => typeof m === 'string') ? normalizeMeasures(v) : fail('sessionExercise.measures'); }
  catch { return fail('sessionExercise.measures'); }
};
const arr = (v: unknown, f: string) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : fail(f));

/** Valida el JSON y lo convierte al modelo: ISO → Date, dataURL → Blob. */
export async function parseBackup(text: string): Promise<Data> {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(text); } catch { return fail('no es JSON'); }
  if (raw?.app !== 'peak-pace') fail('no es un respaldo de Peak Pace');
  // v1: antes de las medidas (todo era reps + peso, en kg/lb). v2: medidas, distancia y tiempos.
  if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) fail(`versión ${raw.schemaVersion} no soportada`);
  const v1 = raw.schemaVersion === 1;

  const exercises = arr(raw.exercises, 'exercises').map((e): Exercise => {
    const name = str(e.name, 'exercise.name');
    return { id: str(e.id, 'exercise.id'), name, normalizedName: normalizeName(name), createdAt: date(e.createdAt, 'exercise.createdAt') };
  });
  const sessions = await Promise.all(
    arr(raw.sessions, 'sessions').map(async (s): Promise<Session> => {
      const photo = optStr(s.photo, 'session.photo');
      if (photo && !photo.startsWith('data:image/')) fail('session.photo');
      return {
        id: str(s.id, 'session.id'),
        date: /^\d{4}-\d{2}-\d{2}$/.test(s.date as string) ? (s.date as string) : fail('session.date'),
        notes: optStr(s.notes, 'session.notes'),
        photo: photo ? await (await fetch(photo)).blob() : undefined,
        durationSeconds: optSeconds(s.durationSeconds, 'session.durationSeconds'),
        createdAt: date(s.createdAt, 'session.createdAt'),
        updatedAt: date(s.updatedAt, 'session.updatedAt'),
      };
    }),
  );
  const sessionExercises = arr(raw.sessionExercises, 'sessionExercises').map((x): SessionExercise => ({
    id: str(x.id, 'sessionExercise.id'),
    sessionId: str(x.sessionId, 'sessionExercise.sessionId'),
    exerciseId: str(x.exerciseId, 'sessionExercise.exerciseId'),
    position: num(x.position, 'sessionExercise.position'),
    measures: v1 ? [...DEFAULT_MEASURES] : measures(x.measures),
    weightUnit: x.weightUnit === 'kg' || x.weightUnit === 'lb' ? x.weightUnit : fail('sessionExercise.weightUnit'),
    distanceUnit: v1 ? 'm' : x.distanceUnit === 'm' || x.distanceUnit === 'km' || x.distanceUnit === 'mi' ? x.distanceUnit : fail('sessionExercise.distanceUnit'),
    durationSeconds: optSeconds(x.durationSeconds, 'sessionExercise.durationSeconds'),
    notes: optStr(x.notes, 'sessionExercise.notes'),
    createdAt: date(x.createdAt, 'sessionExercise.createdAt'),
  }));
  const exerciseSets = arr(raw.exerciseSets, 'exerciseSets').map((x): ExerciseSet => ({
    id: str(x.id, 'exerciseSet.id'),
    sessionExerciseId: str(x.sessionExerciseId, 'exerciseSet.sessionExerciseId'),
    position: num(x.position, 'exerciseSet.position'),
    reps: optNum(x.reps, 'exerciseSet.reps'),
    weight: optNum(x.weight, 'exerciseSet.weight'),
    distance: optNum(x.distance, 'exerciseSet.distance'),
    durationSeconds: optSeconds(x.durationSeconds, 'exerciseSet.durationSeconds'),
    calories: optNum(x.calories, 'exerciseSet.calories'),
    isPersonalBest: typeof x.isPersonalBest === 'boolean' ? x.isPersonalBest : fail('exerciseSet.isPersonalBest'),
    notes: optStr(x.notes, 'exerciseSet.notes'),
    createdAt: date(x.createdAt, 'exerciseSet.createdAt'),
  }));
  return { exercises, sessions, sessionExercises, exerciseSets };
}

// ── Combinar ────────────────────────────────────────────────────────────────

/**
 * Qué agregar de `incoming` sobre `local`. Lo que ya existe (por id) se salta;
 * los ejercicios se emparejan por normalizedName y se reasigna su id;
 * los registros cuyo padre no existe en ninguno de los dos lados se descartan.
 */
export function mergeData(local: Data, incoming: Data): Data & { dropped: number } {
  const out: Data & { dropped: number } = { exercises: [], sessions: [], sessionExercises: [], exerciseSets: [], dropped: 0 };
  const exerciseIdByName = new Map(local.exercises.map((e) => [e.normalizedName, e.id]));
  const exerciseIds = new Set(local.exercises.map((e) => e.id));
  const remap = new Map<string, string>();

  for (const e of incoming.exercises) {
    const sameName = exerciseIdByName.get(e.normalizedName);
    if (sameName) remap.set(e.id, sameName);
    else if (!exerciseIds.has(e.id)) {
      out.exercises.push(e);
      exerciseIdByName.set(e.normalizedName, e.id);
      exerciseIds.add(e.id);
    }
  }

  const sessionIds = new Set(local.sessions.map((s) => s.id));
  for (const s of incoming.sessions) if (!sessionIds.has(s.id)) { out.sessions.push(s); sessionIds.add(s.id); }

  const seIds = new Set(local.sessionExercises.map((x) => x.id));
  for (const x of incoming.sessionExercises) {
    if (seIds.has(x.id)) continue;
    const exerciseId = remap.get(x.exerciseId) ?? x.exerciseId;
    if (!sessionIds.has(x.sessionId) || !exerciseIds.has(exerciseId)) { out.dropped++; continue; }
    out.sessionExercises.push({ ...x, exerciseId });
    seIds.add(x.id);
  }

  const setIds = new Set(local.exerciseSets.map((x) => x.id));
  for (const x of incoming.exerciseSets) {
    if (setIds.has(x.id)) continue;
    if (!seIds.has(x.sessionExerciseId)) { out.dropped++; continue; }
    out.exerciseSets.push(x);
    setIds.add(x.id);
  }
  return out;
}

const EMPTY: Data = { exercises: [], sessions: [], sessionExercises: [], exerciseSets: [] };

/** Importa en una sola transacción. Devuelve cuántos registros huérfanos se descartaron. */
export const importBackup = (incoming: Data, mode: 'replace' | 'merge') =>
  write(async (tx) => {
    let local = EMPTY;
    if (mode === 'replace') for (const s of STORES) await tx.objectStore(s).clear();
    else {
      const [exercises, sessions, sessionExercises, exerciseSets] = await Promise.all(STORES.map((s) => tx.objectStore(s).getAll())) as
        [Exercise[], Session[], SessionExercise[], ExerciseSet[]];
      local = { exercises, sessions, sessionExercises, exerciseSets };
    }
    const m = mergeData(local, incoming);
    for (const e of m.exercises) await tx.objectStore('exercises').add(e);
    for (const s of m.sessions) await tx.objectStore('sessions').add(s);
    for (const x of m.sessionExercises) await tx.objectStore('sessionExercises').add(x);
    for (const x of m.exerciseSets) await tx.objectStore('exerciseSets').add(x);
    return m.dropped;
  });
