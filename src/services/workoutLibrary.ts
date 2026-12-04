import type { SavedWorkout, WorkoutCategory, WorkoutStep } from '../types/workout';
import {
  LORENZO_400M_INTERVALS_WORKOUT,
  SAMPLE_WORKOUT_FROM_SCREENSHOT,
} from './visionParser';
import {
  ROMA_OSTIA_2024_ROUTE,
  buildRouteWorkoutSteps,
} from '../utils/gpxRouteParser';

const STORAGE_KEY = 'tc_saved_workouts_v1';
const SEEDED_ROMA_OSTIA_KEY = 'tc_seeded_roma_ostia_v1';

export const WORKOUT_CATEGORIES: Array<{
  id: WorkoutCategory;
  label: string;
  color: string;
}> = [
  { id: 'intervals', label: 'Ripetute', color: '#ff4d2e' },
  { id: 'easy_z2', label: 'Fondo Lento / Z2', color: '#10b981' },
  { id: 'progression', label: 'Progressivo', color: '#38bdf8' },
  { id: 'tempo', label: 'Tempo / Soglia', color: '#fbbf24' },
  { id: 'hills', label: 'Collinare', color: '#a78bfa' },
  { id: 'route', label: 'Percorso / Gara', color: '#22d3ee' },
  { id: 'custom', label: 'Personalizzato', color: '#94a3b8' },
];

export function getCategoryMeta(cat: WorkoutCategory) {
  return WORKOUT_CATEGORIES.find((c) => c.id === cat) || WORKOUT_CATEGORIES[6];
}

const ROMA_OSTIA_PRESET_BUILT = buildRouteWorkoutSteps(ROMA_OSTIA_2024_ROUTE, {
  startKm: 0,
  endKm: ROMA_OSTIA_2024_ROUTE.totalDistanceKm,
  segmentLengthKm: 0.5,
  guideMode: 'gap_pace',
  basePaceSecPerKm: 315,
  hrMinBpm: 143,
  hrMaxBpm: 153,
  hrZoneName: 'Zona 2',
  downhillMode: 'offset1',
  maxInclinePct: 10,
});

export const ROMA_OSTIA_SAVED_WORKOUT: SavedWorkout = {
  id: 'preset-roma-ostia-2024',
  name: 'Roma-Ostia 2024 (21.17 km)',
  category: 'route',
  notes: `Altimetria reale GPX · D+ ${ROMA_OSTIA_2024_ROUTE.elevationGainM}m / D- ${ROMA_OSTIA_2024_ROUTE.elevationLossM}m · Ritmo GAP 5:15/km`,
  updatedAt: '2026-12-04T17:00:00.000Z',
  steps: ROMA_OSTIA_PRESET_BUILT.steps,
  routeProfile: ROMA_OSTIA_2024_ROUTE.profile,
};

export const DEFAULT_SAVED_WORKOUTS: SavedWorkout[] = [
  ROMA_OSTIA_SAVED_WORKOUT,
  {
    id: 'preset-lorenzo-400m',
    name: "Lorenzo's Ripetute da 400m",
    category: 'intervals',
    notes: '2km risc + 2x(5x400m @ 4:40 / 60s) + 1.5km defat',
    updatedAt: '2026-12-03T18:00:00.000Z',
    steps: LORENZO_400M_INTERVALS_WORKOUT,
  },
  {
    id: 'preset-easy-z2-40',
    name: 'Fondo Lento Aerobico Z2 (40 min)',
    category: 'easy_z2',
    notes: '10min risc + 25min Z2 (143-153 bpm) + 5min defat',
    updatedAt: '2026-12-03T12:00:00.000Z',
    steps: [
      {
        id: 'ez-1',
        phaseType: 'warmup',
        label: 'Riscaldamento',
        durationType: 'time',
        durationValue: 600,
        targetType: 'pace',
        targetMin: 375,
        targetMax: 390,
        inclinePct: 0,
      },
      {
        id: 'ez-2',
        phaseType: 'run',
        label: 'Corsa Aerobica Z2',
        durationType: 'time',
        durationValue: 1500,
        targetType: 'hr_zone',
        targetMin: 143,
        targetMax: 153,
        zoneName: 'Zona 2',
        inclinePct: 0.5,
      },
      {
        id: 'ez-3',
        phaseType: 'cooldown',
        label: 'Defaticamento',
        durationType: 'time',
        durationValue: 300,
        targetType: 'pace',
        targetMin: 390,
        targetMax: 410,
        inclinePct: 0,
      },
    ],
  },
  {
    id: 'preset-prog-7k',
    name: 'Progressivo 7 km',
    category: 'progression',
    notes: '2km @ 6:10 + 2km @ 5:40 + 2km @ 5:10 + 1km defat',
    updatedAt: '2026-12-03T12:00:00.000Z',
    steps: [
      {
        id: 'pr-1',
        phaseType: 'warmup',
        label: 'Avvio facile',
        durationType: 'distance',
        durationValue: 2.0,
        targetType: 'pace',
        targetMin: 365,
        targetMax: 375,
        inclinePct: 0,
      },
      {
        id: 'pr-2',
        phaseType: 'run',
        label: 'Medio',
        durationType: 'distance',
        durationValue: 2.0,
        targetType: 'pace',
        targetMin: 335,
        targetMax: 345,
        inclinePct: 0,
      },
      {
        id: 'pr-3',
        phaseType: 'run',
        label: 'Svelto finale',
        durationType: 'distance',
        durationValue: 2.0,
        targetType: 'pace',
        targetMin: 305,
        targetMax: 315,
        inclinePct: 0,
      },
      {
        id: 'pr-4',
        phaseType: 'cooldown',
        label: 'Defaticamento',
        durationType: 'distance',
        durationValue: 1.0,
        targetType: 'pace',
        targetMin: 380,
        targetMax: 395,
        inclinePct: 0,
      },
    ],
  },
  {
    id: 'preset-mixed-hr-pace',
    name: 'Misto Ritmo + Zone Cardio',
    category: 'tempo',
    notes: '5 blocchi da 500m alternando Ritmo e Z2/Z3',
    updatedAt: '2026-12-03T12:00:00.000Z',
    steps: SAMPLE_WORKOUT_FROM_SCREENSHOT,
  },
];

export function estimateWorkoutMetrics(steps: WorkoutStep[]): {
  totalDistanceKm: number;
  estimatedDurationMin: number;
} {
  let totalDistanceKm = 0;
  let estimatedSec = 0;
  for (const s of steps) {
    const avgPace = s.targetType === 'pace' ? (s.targetMin + s.targetMax) / 2 : 360;
    if (s.durationType === 'distance') {
      totalDistanceKm += s.durationValue;
      estimatedSec += s.durationValue * avgPace;
    } else {
      estimatedSec += s.durationValue;
      totalDistanceKm += s.durationValue / Math.max(180, avgPace);
    }
  }
  return {
    totalDistanceKm: Math.round(totalDistanceKm * 100) / 100,
    estimatedDurationMin: Math.max(1, Math.round(estimatedSec / 60)),
  };
}

export function loadLocalWorkouts(): SavedWorkout[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SAVED_WORKOUTS;
    const parsed = JSON.parse(raw) as SavedWorkout[];
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_SAVED_WORKOUTS;
    const hasRomaOstia = parsed.some((w) => w.id === ROMA_OSTIA_SAVED_WORKOUT.id);
    if (!hasRomaOstia && !localStorage.getItem(SEEDED_ROMA_OSTIA_KEY)) {
      const updated = [ROMA_OSTIA_SAVED_WORKOUT, ...parsed];
      localStorage.setItem(SEEDED_ROMA_OSTIA_KEY, '1');
      saveLocalWorkouts(updated);
      return updated;
    }
    return parsed;
  } catch {
    return DEFAULT_SAVED_WORKOUTS;
  }
}

export function saveLocalWorkouts(list: SavedWorkout[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore quota errors
  }
}

export function mergeWorkouts(local: SavedWorkout[], remote: SavedWorkout[]): SavedWorkout[] {
  const map = new Map<string, SavedWorkout>();
  for (const w of local) map.set(w.id, w);
  for (const r of remote) {
    const existing = map.get(r.id);
    if (!existing || new Date(r.updatedAt).getTime() >= new Date(existing.updatedAt).getTime()) {
      map.set(r.id, r);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

export async function fetchRemoteWorkouts(): Promise<SavedWorkout[] | null> {
  try {
    const res = await fetch('api/workouts', { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return null;
    const json = (await res.json()) as { workouts?: SavedWorkout[] };
    return Array.isArray(json.workouts) ? json.workouts : [];
  } catch {
    return null;
  }
}

export async function saveRemoteWorkouts(list: SavedWorkout[]): Promise<boolean> {
  try {
    const res = await fetch('api/workouts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workouts: list }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
