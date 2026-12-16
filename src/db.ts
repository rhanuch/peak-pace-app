import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction, type StoreNames } from 'idb';

export type WeightUnit = 'kg' | 'lb';
export type DistanceUnit = 'm' | 'km' | 'mi';
export type LocalDate = string; // "YYYY-MM-DD", día de calendario local, sin hora

/** Qué se mide en cada serie de un ejercicio (columnas de su tabla), en este orden. */
export const MEASURES = ['reps', 'weight', 'distance', 'time', 'calories'] as const;
export type Measure = (typeof MEASURES)[number];
export const DEFAULT_MEASURES: Measure[] = ['reps', 'weight'];
export const MAX_MEASURES = 3; // para que la fila de la serie quepa a 320 px
/** Campo de ExerciseSet donde se guarda cada medida. */
export const MEASURE_FIELD = { reps: 'reps', weight: 'weight', distance: 'distance', time: 'durationSeconds', calories: 'calories' } as const;

export interface Exercise {
  id: string;
  name: string;
  normalizedName: string;
  createdAt: Date;
}

export interface Session {
  id: string;
  date: LocalDate;
  notes?: string;
  photo?: Blob;
  durationSeconds?: number; // tiempo total de la sesión, opcional
  createdAt: Date;
  updatedAt: Date;
}

export interface SessionExercise {
  id: string;
  sessionId: string; // FK → Session.id
  exerciseId: string; // FK → Exercise.id
  position: number;
  measures: Measure[]; // 1 a MAX_MEASURES, en el orden de MEASURES; por defecto las de la última vez
  weightUnit: WeightUnit;
  distanceUnit: DistanceUnit;
  durationSeconds?: number; // tiempo del ejercicio, opcional (incluye descansos: no es la suma de las series)
  notes?: string;
  createdAt: Date;
}

export interface ExerciseSet {
  id: string;
  sessionExerciseId: string; // FK → SessionExercise.id
  position: number;
  reps?: number;
  weight?: number; // en la weightUnit de su SessionExercise
  distance?: number; // en la distanceUnit de su SessionExercise
  durationSeconds?: number;
  calories?: number;
  isPersonalBest: boolean; // ponytail: ya no se marca a mano (el PB se calculará); se conserva lo guardado y las series nuevas van en false
  notes?: string;
  createdAt: Date;
}

interface PeakPaceDB extends DBSchema {
  exercises: { key: string; value: Exercise; indexes: { normalizedName: string } };
  sessions: { key: string; value: Session; indexes: { date: string } };
  sessionExercises: { key: string; value: SessionExercise; indexes: { sessionId: string; exerciseId: string } };
  exerciseSets: { key: string; value: ExerciseSet; indexes: { sessionExerciseId: string } };
}

type StoreName = StoreNames<PeakPaceDB>;
export type Tx = IDBPTransaction<PeakPaceDB, StoreName[], 'readwrite'>;
export const STORES: StoreName[] = ['exercises', 'sessions', 'sessionExercises', 'exerciseSets'];

let dbPromise: Promise<IDBPDatabase<PeakPaceDB>> | undefined;
export const db = () =>
  (dbPromise ??= openDB<PeakPaceDB>('peak-pace', 2, {
    async upgrade(d, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) createStores(d);
      // v2: medidas y unidad de distancia por ejercicio en la sesión; lo de antes era reps + peso.
      else if (oldVersion < 2)
        for (let c = await tx.objectStore('sessionExercises').openCursor(); c; c = await c.continue())
          await c.update({ ...c.value, measures: c.value.measures ?? [...DEFAULT_MEASURES], distanceUnit: c.value.distanceUnit ?? 'm' });
    },
  }));

function createStores(d: IDBPDatabase<PeakPaceDB>) {
      d.createObjectStore('exercises', { keyPath: 'id' }).createIndex('normalizedName', 'normalizedName', { unique: true });
      d.createObjectStore('sessions', { keyPath: 'id' }).createIndex('date', 'date');
      const se = d.createObjectStore('sessionExercises', { keyPath: 'id' });
      se.createIndex('sessionId', 'sessionId');
      se.createIndex('exerciseId', 'exerciseId');
      d.createObjectStore('exerciseSets', { keyPath: 'id' }).createIndex('sessionExerciseId', 'sessionExerciseId');
}

export const SAVED = 'peak-pace:saved';

/** Una sola transacción sobre todos los stores: si fn lanza, no se escribe nada. */
export async function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = (await db()).transaction(STORES, 'readwrite');
  try {
    const result = await fn(tx);
    await tx.done;
    globalThis.dispatchEvent?.(new Event(SAVED)); // la UI muestra «Guardado»
    return result;
  } catch (e) {
    tx.done.catch(() => {});
    try { tx.abort(); } catch { /* ya terminó */ }
    throw e;
  }
}

export const normalizeName = (s: string) =>
  s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, '');

export const today = (): LocalDate => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

const uuid = () => crypto.randomUUID();

async function must<T>(p: Promise<T | undefined>, what: string): Promise<T> {
  const v = await p;
  if (!v) throw new Error(`${what} no existe`);
  return v;
}

const touchSession = async (tx: Tx, sessionId: string) => {
  const s = await tx.objectStore('sessions').get(sessionId);
  if (s) await tx.objectStore('sessions').put({ ...s, updatedAt: new Date() });
};

async function deleteSessionExerciseCascade(tx: Tx, id: string) {
  const sets = tx.objectStore('exerciseSets');
  for (const k of await sets.index('sessionExerciseId').getAllKeys(id)) await sets.delete(k);
  await tx.objectStore('sessionExercises').delete(id);
}

// ── Sesiones ────────────────────────────────────────────────────────────────

export async function listSessions() {
  const d = await db();
  const sessions = (await d.getAllFromIndex('sessions', 'date')).reverse();
  return Promise.all(
    sessions.map(async (s) => ({ session: s, exerciseCount: await d.countFromIndex('sessionExercises', 'sessionId', s.id) })),
  );
}

export const getSession = async (id: string) => (await db()).get('sessions', id);

export const createSession = () =>
  write(async (tx) => {
    const now = new Date();
    const s: Session = { id: uuid(), date: today(), createdAt: now, updatedAt: now };
    await tx.objectStore('sessions').add(s);
    return s;
  });

/** Cambia solo los campos dados, sobre lo que está guardado (no sobre una copia vieja de la vista). */
export const patchSession = (id: string, patch: Partial<Pick<Session, 'date' | 'notes' | 'photo' | 'durationSeconds'>>) =>
  write(async (tx) => {
    const s = await must(tx.objectStore('sessions').get(id), 'La sesión');
    await tx.objectStore('sessions').put({ ...s, ...patch, updatedAt: new Date() });
  });

export const deleteSession = (id: string) =>
  write(async (tx) => {
    for (const se of await tx.objectStore('sessionExercises').index('sessionId').getAllKeys(id))
      await deleteSessionExerciseCascade(tx, se);
    await tx.objectStore('sessions').delete(id);
  });

export interface Block { sessionExercise: SessionExercise; exercise: Exercise; sets: ExerciseSet[] }

export async function getSessionBlocks(sessionId: string): Promise<Block[]> {
  const tx = (await db()).transaction(STORES);
  const ses = await tx.objectStore('sessionExercises').index('sessionId').getAll(sessionId);
  const blocks = await Promise.all(
    ses.map(async (se) => ({
      sessionExercise: se,
      exercise: (await tx.objectStore('exercises').get(se.exerciseId))!,
      sets: (await tx.objectStore('exerciseSets').index('sessionExerciseId').getAll(se.id)).sort(byPosition),
    })),
  );
  return blocks.sort((a, b) => byPosition(a.sessionExercise, b.sessionExercise));
}

const byPosition = (a: { position: number }, b: { position: number }) => a.position - b.position;

// ── Ejercicios (catálogo) ───────────────────────────────────────────────────

export const listExercises = async () =>
  (await (await db()).getAll('exercises')).sort((a, b) => a.name.localeCompare(b.name, 'es'));

export const getExercise = async (id: string) => (await db()).get('exercises', id);

export const findOrCreateExercise = (name: string) =>
  write(async (tx) => {
    name = name.trim();
    const normalizedName = normalizeName(name);
    if (!normalizedName) throw new Error('El nombre no puede estar vacío');
    const store = tx.objectStore('exercises');
    const existing = await store.index('normalizedName').get(normalizedName);
    if (existing) return existing;
    const e: Exercise = { id: uuid(), name, normalizedName, createdAt: new Date() };
    await store.add(e);
    return e;
  });

export const renameExercise = (id: string, name: string) =>
  write(async (tx) => {
    name = name.trim();
    const normalizedName = normalizeName(name);
    if (!normalizedName) throw new Error('El nombre no puede estar vacío');
    const store = tx.objectStore('exercises');
    const clash = await store.index('normalizedName').get(normalizedName);
    if (clash && clash.id !== id) throw new Error(`Ya existe «${clash.name}»`);
    await store.put({ ...(await must(store.get(id), 'El ejercicio')), name, normalizedName });
  });

export async function exerciseUsage(id: string) {
  const tx = (await db()).transaction(STORES);
  const ses = await tx.objectStore('sessionExercises').index('exerciseId').getAll(id);
  let sets = 0;
  for (const se of ses) sets += await tx.objectStore('exerciseSets').index('sessionExerciseId').count(se.id);
  return { sessions: new Set(ses.map((se) => se.sessionId)).size, sets };
}

export const deleteExercise = (id: string) =>
  write(async (tx) => {
    for (const se of await tx.objectStore('sessionExercises').index('exerciseId').getAllKeys(id))
      await deleteSessionExerciseCascade(tx, se);
    await tx.objectStore('exercises').delete(id);
  });

export interface HistoryEntry { session: Session; sessionExercise: SessionExercise; sets: ExerciseSet[] }

/** Todas las apariciones del ejercicio, de la más reciente a la más antigua. */
export async function exerciseHistory(exerciseId: string): Promise<HistoryEntry[]> {
  const tx = (await db()).transaction(STORES);
  const ses = await tx.objectStore('sessionExercises').index('exerciseId').getAll(exerciseId);
  const entries = await Promise.all(
    ses.map(async (se) => ({
      session: (await tx.objectStore('sessions').get(se.sessionId))!,
      sessionExercise: se,
      sets: (await tx.objectStore('exerciseSets').index('sessionExerciseId').getAll(se.id)).sort(byPosition),
    })),
  );
  return entries.sort(
    (a, b) =>
      b.session.date.localeCompare(a.session.date) ||
      b.sessionExercise.createdAt.getTime() - a.sessionExercise.createdAt.getTime(),
  );
}

// ── Ejercicios dentro de una sesión ─────────────────────────────────────────

export const addSessionExercise = (sessionId: string, exerciseId: string) =>
  write(async (tx) => {
    await must(tx.objectStore('sessions').get(sessionId), 'La sesión');
    await must(tx.objectStore('exercises').get(exerciseId), 'El ejercicio');
    const store = tx.objectStore('sessionExercises');
    // Medidas y unidades: las de la última vez que se hizo este ejercicio.
    let last: { date: string; se: SessionExercise } | undefined;
    for (const se of await store.index('exerciseId').getAll(exerciseId)) {
      const date = (await tx.objectStore('sessions').get(se.sessionId))?.date ?? '';
      if (!last || date > last.date || (date === last.date && se.createdAt > last.se.createdAt)) last = { date, se };
    }
    const se: SessionExercise = {
      id: uuid(),
      sessionId,
      exerciseId,
      position: await store.index('sessionId').count(sessionId),
      measures: last?.se.measures ?? [...DEFAULT_MEASURES],
      weightUnit: last?.se.weightUnit ?? 'kg',
      distanceUnit: last?.se.distanceUnit ?? 'm',
      createdAt: new Date(),
    };
    await store.add(se);
    await touchSession(tx, sessionId);
    return se;
  });

/** Ordena y valida: sin repetidas, de 1 a MAX_MEASURES. */
export function normalizeMeasures(ms: readonly string[]): Measure[] {
  const out = MEASURES.filter((m) => ms.includes(m));
  if (out.length !== ms.length || !out.length || out.length > MAX_MEASURES)
    throw new Error(`Elige entre 1 y ${MAX_MEASURES} medidas`);
  return out;
}

export const patchSessionExercise = (
  id: string,
  patch: Partial<Pick<SessionExercise, 'measures' | 'weightUnit' | 'distanceUnit' | 'durationSeconds' | 'notes'>>,
) =>
  write(async (tx) => {
    if (patch.measures) patch = { ...patch, measures: normalizeMeasures(patch.measures) };
    const se = await must(tx.objectStore('sessionExercises').get(id), 'El ejercicio de la sesión');
    await tx.objectStore('sessionExercises').put({ ...se, ...patch });
    await touchSession(tx, se.sessionId);
  });

export const removeSessionExercise = (se: SessionExercise) =>
  write(async (tx) => {
    await deleteSessionExerciseCascade(tx, se.id);
    await touchSession(tx, se.sessionId);
  });

// ── Series ──────────────────────────────────────────────────────────────────

export type SetInput = Pick<ExerciseSet, 'reps' | 'weight' | 'distance' | 'durationSeconds' | 'calories' | 'isPersonalBest' | 'notes'>;

export const addSet = (sessionExerciseId: string, input: SetInput) =>
  write(async (tx) => {
    const se = await must(tx.objectStore('sessionExercises').get(sessionExerciseId), 'El ejercicio de la sesión');
    const store = tx.objectStore('exerciseSets');
    const set: ExerciseSet = {
      ...input,
      id: uuid(),
      sessionExerciseId,
      position: await store.index('sessionExerciseId').count(sessionExerciseId),
      createdAt: new Date(),
    };
    await store.add(set);
    await touchSession(tx, se.sessionId);
    return set;
  });

/** Deshacer un borrado: vuelve a insertar la serie tal cual, si su ejercicio de sesión sigue existiendo. */
export const restoreSet = (set: ExerciseSet) =>
  write(async (tx) => {
    const se = await must(tx.objectStore('sessionExercises').get(set.sessionExerciseId), 'El ejercicio de la sesión');
    await tx.objectStore('exerciseSets').put(set);
    await touchSession(tx, se.sessionId);
  });

export const updateSet = (set: ExerciseSet, input: SetInput) =>
  write(async (tx) => {
    const se = await must(tx.objectStore('sessionExercises').get(set.sessionExerciseId), 'El ejercicio de la sesión');
    await tx.objectStore('exerciseSets').put({ ...set, ...input });
    await touchSession(tx, se.sessionId);
  });

export const deleteSet = (set: ExerciseSet) =>
  write(async (tx) => {
    await tx.objectStore('exerciseSets').delete(set.id);
    const se = await tx.objectStore('sessionExercises').get(set.sessionExerciseId);
    if (se) await touchSession(tx, se.sessionId);
  });
