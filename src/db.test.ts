import { expect, test } from 'vitest';
import { normalizeName, type Exercise, type ExerciseSet, type Session, type SessionExercise } from './db';
import { mergeData, parseBackup, type Data } from './backup';

const t = new Date('2026-12-15T12:00:00Z');
const ex = (id: string, name: string): Exercise => ({ id, name, normalizedName: normalizeName(name), createdAt: t });
const ses = (id: string): Session => ({ id, date: '2026-12-15', createdAt: t, updatedAt: t });
const se = (id: string, sessionId: string, exerciseId: string): SessionExercise =>
  ({ id, sessionId, exerciseId, position: 0, measures: ['reps', 'weight'], weightUnit: 'lb', distanceUnit: 'm', createdAt: t });
const set = (id: string, sessionExerciseId: string): ExerciseSet =>
  ({ id, sessionExerciseId, position: 0, reps: 10, weight: 20, isPersonalBest: false, createdAt: t });

test('normalizeName unifica mayúsculas, tildes y espacios', () => {
  for (const s of ['Wall Ball', 'wall ball', 'wallball ', '  WÁLL  bàll']) expect(normalizeName(s)).toBe('wallball');
});

test('mergeData reasigna ejercicios por nombre, salta ids existentes y descarta huérfanos', () => {
  const local: Data = { exercises: [ex('L1', 'Wall ball')], sessions: [ses('S1')], sessionExercises: [], exerciseSets: [] };
  const incoming: Data = {
    exercises: [ex('R1', 'wallball'), ex('R2', 'Deadlift')],
    sessions: [ses('S1'), ses('S2')],
    sessionExercises: [se('A', 'S2', 'R1'), se('B', 'S2', 'R2'), se('C', 'S9', 'R2'), se('D', 'S2', 'R9')],
    exerciseSets: [set('x', 'A'), set('y', 'C'), set('z', 'Z')],
  };
  const m = mergeData(local, incoming);
  expect(m.exercises.map((e) => e.id)).toEqual(['R2']);
  expect(m.sessions.map((s) => s.id)).toEqual(['S2']);
  expect(m.sessionExercises.map((x) => [x.id, x.exerciseId])).toEqual([['A', 'L1'], ['B', 'R2']]);
  expect(m.exerciseSets.map((x) => x.id)).toEqual(['x']);
  expect(m.dropped).toBe(4); // C (sesión S9), D (ejercicio R9), y (padre C), z (padre Z)
});

test('parseBackup revive fechas y rechaza archivos ajenos o mal formados', async () => {
  const good = { app: 'peak-pace', schemaVersion: 2, exportedAt: t.toISOString(),
    exercises: [ex('R1', 'Wall ball')], sessions: [ses('S1')], sessionExercises: [se('A', 'S1', 'R1')], exerciseSets: [set('x', 'A')] };
  const d = await parseBackup(JSON.stringify(good));
  expect(d.sessions[0].createdAt).toEqual(t);
  expect(d.exerciseSets[0].createdAt).toBeInstanceOf(Date);
  await expect(parseBackup('{"app":"otra"}')).rejects.toThrow('Archivo inválido');
  await expect(parseBackup(JSON.stringify({ ...good, sessions: [{ ...ses('S1'), date: '15/12/2026' }] }))).rejects.toThrow('session.date');
  await expect(parseBackup(JSON.stringify({ ...good, sessionExercises: [{ ...se('A', 'S1', 'R1'), weightUnit: 'g' }] }))).rejects.toThrow('weightUnit');
});

test('parseBackup lee respaldos v1 (antes de las medidas) y valida las medidas de v2', async () => {
  const { measures: _m, distanceUnit: _d, ...oldSe } = se('A', 'S1', 'R1');
  const v1 = { app: 'peak-pace', schemaVersion: 1, exportedAt: t.toISOString(),
    exercises: [ex('R1', 'Wall ball')], sessions: [ses('S1')], sessionExercises: [oldSe], exerciseSets: [set('x', 'A')] };
  const d = await parseBackup(JSON.stringify(v1));
  expect(d.sessionExercises[0]).toMatchObject({ measures: ['reps', 'weight'], weightUnit: 'lb', distanceUnit: 'm' });

  const v2 = (x: object) => JSON.stringify({ ...v1, schemaVersion: 2, sessionExercises: [{ ...se('A', 'S1', 'R1'), ...x }] });
  const sled = await parseBackup(v2({ measures: ['time', 'weight', 'distance'], distanceUnit: 'km', durationSeconds: 125 }));
  expect(sled.sessionExercises[0]).toMatchObject({ measures: ['weight', 'distance', 'time'], distanceUnit: 'km', durationSeconds: 125 });
  for (const measures of [[], ['reps', 'reps'], ['reps', 'weight', 'distance', 'time'], ['peso'], 'reps'])
    await expect(parseBackup(v2({ measures }))).rejects.toThrow('measures');
  await expect(parseBackup(v2({ distanceUnit: 'yd' }))).rejects.toThrow('distanceUnit');
  await expect(parseBackup(v2({ durationSeconds: -1 }))).rejects.toThrow('durationSeconds');
});
