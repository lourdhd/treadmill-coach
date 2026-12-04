import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Copy,
  FileText,
  HelpCircle,
  ImagePlus,
  Layers,
  Mountain,
  Play,
  Plus,
  Repeat,
  Save,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  Volume2,
} from 'lucide-react';
import type {
  AiSettings,
  RouteGuideMode,
  SafetySettings,
  SavedWorkout,
  TtsSettings,
  WorkoutCategory,
  WorkoutStep,
} from '../types/workout';
import { formatPace } from '../services/hrController';
import {
  ROMA_OSTIA_2024_ROUTE,
  buildRouteWorkoutSteps,
  parseGpxXml,
  type ParsedGpxRoute,
} from '../utils/gpxRouteParser';
import {
  EXAMPLE_TEXT_400M,
  formatWorkoutToText,
  parseWorkoutText,
} from '../utils/workoutTextParser';
import {
  WORKOUT_CATEGORIES,
  estimateWorkoutMetrics,
  getCategoryMeta,
} from '../services/workoutLibrary';
import { precacheWorkoutAudio } from '../services/ttsService';
import { RouteElevationPreview, WorkoutProfileBar } from './LiveVisuals';

type StudioSubTab = 'library' | 'route' | 'text' | 'builder' | 'vision';

interface WorkoutStudioViewProps {
  steps: WorkoutStep[];
  setSteps: React.Dispatch<React.SetStateAction<WorkoutStep[]>>;
  totalDistanceKm: number;
  savedWorkouts: SavedWorkout[];
  activeWorkoutId: string | null;
  activeWorkoutName: string;
  activeWorkoutCategory: WorkoutCategory;
  librarySyncAvailable: boolean;
  onSelectWorkout: (w: SavedWorkout, goRun?: boolean) => void;
  onSaveWorkout: (name: string, category: WorkoutCategory, stepsToSave: WorkoutStep[], asNew?: boolean) => void;
  onDuplicateWorkout: (w: SavedWorkout) => void;
  onDeleteWorkout: (id: string) => void;
  onUpdateActiveMeta: (name: string, category: WorkoutCategory) => void;
  // Vision AI & navigation
  aiSettings: AiSettings;
  selectedFiles: File[];
  setSelectedFiles: (files: File[]) => void;
  parsing: boolean;
  parseError: string | null;
  setParseError: (err: string | null) => void;
  onAnalyzeScreenshots: () => Promise<boolean>;
  // Audio pre-cache & tabs
  ttsSettings: TtsSettings;
  safety: SafetySettings;
  ttsBusy: boolean;
  setTtsBusy: (b: boolean) => void;
  setTtsStatusMsg: (m: string | null) => void;
  workoutTtsEstimate: {
    totalCues: number;
    alreadyCached: number;
    toGenerate: number;
    estimatedCredits: number;
  } | null;
  refreshTtsStats: () => Promise<void>;
  onGoRun: () => void;
  onGoSim: () => void;
  onGoSettings: () => void;
}

export function WorkoutStudioView({
  steps,
  setSteps,
  totalDistanceKm,
  savedWorkouts,
  activeWorkoutId,
  activeWorkoutName,
  activeWorkoutCategory,
  librarySyncAvailable,
  onSelectWorkout,
  onSaveWorkout,
  onDuplicateWorkout,
  onDeleteWorkout,
  onUpdateActiveMeta,
  aiSettings,
  selectedFiles,
  setSelectedFiles,
  parsing,
  parseError,
  setParseError,
  onAnalyzeScreenshots,
  ttsSettings,
  safety,
  ttsBusy,
  setTtsBusy,
  setTtsStatusMsg,
  workoutTtsEstimate,
  refreshTtsStats,
  onGoRun,
  onGoSim,
  onGoSettings,
}: WorkoutStudioViewProps) {
  const [subTab, setSubTab] = useState<StudioSubTab>('library');
  const [catFilter, setCatFilter] = useState<'all' | WorkoutCategory>('all');
  const [statusToast, setStatusToast] = useState<string | null>(null);

  // Text importer state
  const [textInput, setTextInput] = useState<string>(EXAMPLE_TEXT_400M);
  const [showSyntaxHelp, setShowSyntaxHelp] = useState(false);
  const [textWorkoutName, setTextWorkoutName] = useState('Nuovo da Testo');
  const [textWorkoutCategory, setTextWorkoutCategory] = useState<WorkoutCategory>('intervals');

  // Repeat series builder modal/drawer state
  const [showRepeatBuilder, setShowRepeatBuilder] = useState(false);
  const [repCount, setRepCount] = useState(5);
  const [repWorkDistKm, setRepWorkDistKm] = useState(0.4);
  const [repWorkDurType, setRepWorkDurType] = useState<'distance' | 'time'>('distance');
  const [repWorkTimeSec, setRepWorkTimeSec] = useState(120);
  const [repWorkTargetType, setRepWorkTargetType] = useState<'pace' | 'hr_zone'>('pace');
  const [repWorkPaceMin, setRepWorkPaceMin] = useState(270);
  const [repWorkPaceMax, setRepWorkPaceMax] = useState(290);
  const [repWorkHrMin, setRepWorkHrMin] = useState(154);
  const [repWorkHrMax, setRepWorkHrMax] = useState(162);
  const [repWorkIncline, setRepWorkIncline] = useState(0);
  const [repRestSec, setRepRestSec] = useState(60);
  const [repRestLabel, setRepRestLabel] = useState('Camminata riposo');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gpxInputRef = useRef<HTMLInputElement | null>(null);

  // GPX Route importer state
  const [activeRoute, setActiveRoute] = useState<ParsedGpxRoute>(ROMA_OSTIA_2024_ROUTE);
  const [gpxError, setGpxError] = useState<string | null>(null);
  const [routeStartKm, setRouteStartKm] = useState(0);
  const [routeEndKm, setRouteEndKm] = useState(ROMA_OSTIA_2024_ROUTE.totalDistanceKm);
  const [routeGuideMode, setRouteGuideMode] = useState<RouteGuideMode>('gap_pace');
  const [routeBasePaceMin, setRouteBasePaceMin] = useState(5);
  const [routeBasePaceSec, setRouteBasePaceSec] = useState(15);
  const [routeHrMin, setRouteHrMin] = useState(143);
  const [routeHrMax, setRouteHrMax] = useState(153);
  const [routeHrZone, setRouteHrZone] = useState('Zona 2');
  const [routeDownhillMode, setRouteDownhillMode] = useState<'zero' | 'offset1'>('offset1');
  const [routeSegLenKm, setRouteSegLenKm] = useState(0.5);
  const [routeWorkoutName, setRouteWorkoutName] = useState('Roma-Ostia 2024');

  const routePreview = useMemo(
    () =>
      buildRouteWorkoutSteps(activeRoute, {
        startKm: routeStartKm,
        endKm: routeEndKm,
        segmentLengthKm: routeSegLenKm,
        guideMode: routeGuideMode,
        basePaceSecPerKm: routeBasePaceMin * 60 + routeBasePaceSec,
        hrMinBpm: routeHrMin,
        hrMaxBpm: routeHrMax,
        hrZoneName: routeHrZone,
        downhillMode: routeDownhillMode,
        maxInclinePct: safety.maxInclinePct,
      }),
    [
      activeRoute,
      routeBasePaceMin,
      routeBasePaceSec,
      routeDownhillMode,
      routeEndKm,
      routeGuideMode,
      routeHrMax,
      routeHrMin,
      routeHrZone,
      routeSegLenKm,
      routeStartKm,
      safety.maxInclinePct,
    ],
  );

  const handleLoadGpxFile = async (file: File | undefined) => {
    if (!file) return;
    setGpxError(null);
    try {
      const xml = await file.text();
      const parsed = parseGpxXml(xml, file.name.replace(/\.gpx$/i, ''));
      setActiveRoute(parsed);
      setRouteStartKm(0);
      setRouteEndKm(parsed.totalDistanceKm);
      setRouteWorkoutName(parsed.name);
      notify(`Percorso "${parsed.name}" caricato (${parsed.totalDistanceKm.toFixed(2)} km).`);
    } catch (err) {
      setGpxError((err as Error).message);
    }
  };

  const parsedText = useMemo(() => parseWorkoutText(textInput), [textInput]);

  const filteredWorkouts = useMemo(() => {
    if (catFilter === 'all') return savedWorkouts;
    return savedWorkouts.filter((w) => w.category === catFilter);
  }, [catFilter, savedWorkouts]);

  const notify = (msg: string) => {
    setStatusToast(msg);
    window.setTimeout(() => setStatusToast((prev) => (prev === msg ? null : prev)), 3200);
  };

  const updateStep = (id: string, patch: Partial<WorkoutStep>) => {
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const duplicateStep = (idx: number) => {
    const src = steps[idx];
    if (!src) return;
    const copy: WorkoutStep = {
      ...src,
      id: `dup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: `${src.label} (copia)`,
    };
    setSteps((prev) => {
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const addQuickStep = (preset: 'warmup' | 'pace' | 'hr' | 'rest' | 'cooldown') => {
    const id = `step-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const newStep: WorkoutStep =
      preset === 'warmup'
        ? {
            id,
            phaseType: 'warmup',
            label: 'Riscaldamento',
            durationType: 'distance',
            durationValue: 1.5,
            targetType: 'pace',
            targetMin: 370,
            targetMax: 385,
            inclinePct: 0,
          }
        : preset === 'cooldown'
          ? {
              id,
              phaseType: 'cooldown',
              label: 'Defaticamento',
              durationType: 'distance',
              durationValue: 1.0,
              targetType: 'pace',
              targetMin: 380,
              targetMax: 395,
              inclinePct: 0,
            }
          : preset === 'rest'
            ? {
                id,
                phaseType: 'rest',
                label: 'Camminata riposo',
                durationType: 'time',
                durationValue: 60,
                targetType: 'pace',
                targetMin: 720,
                targetMax: 720,
                inclinePct: 0,
              }
            : preset === 'hr'
              ? {
                  id,
                  phaseType: 'run',
                  label: 'Corsa Zona 2',
                  durationType: 'time',
                  durationValue: 600,
                  targetType: 'hr_zone',
                  targetMin: 143,
                  targetMax: 153,
                  zoneName: 'Zona 2',
                  inclinePct: 0,
                }
              : {
                  id,
                  phaseType: 'run',
                  label: 'Corsa Ritmo',
                  durationType: 'distance',
                  durationValue: 1.0,
                  targetType: 'pace',
                  targetMin: 315,
                  targetMax: 330,
                  inclinePct: 0,
                };
    setSteps((prev) => [...prev, newStep]);
  };

  const insertRepeatSeries = () => {
    const count = Math.max(1, Math.min(30, repCount));
    const batch: WorkoutStep[] = [];
    const baseTs = Date.now();
    for (let i = 1; i <= count; i++) {
      batch.push({
        id: `rep-${baseTs}-w-${i}`,
        phaseType: 'run',
        label: `Ripetuta (${i}/${count})`,
        durationType: repWorkDurType,
        durationValue: repWorkDurType === 'distance' ? repWorkDistKm : repWorkTimeSec,
        targetType: repWorkTargetType,
        targetMin: repWorkTargetType === 'pace' ? repWorkPaceMin : repWorkHrMin,
        targetMax: repWorkTargetType === 'pace' ? repWorkPaceMax : repWorkHrMax,
        ...(repWorkTargetType === 'hr_zone' ? { zoneName: 'Zona FC' } : {}),
        inclinePct: repWorkIncline,
      });
      if (repRestSec > 0) {
        batch.push({
          id: `rep-${baseTs}-r-${i}`,
          phaseType: 'rest',
          label: `${repRestLabel} (${i}/${count})`,
          durationType: 'time',
          durationValue: repRestSec,
          targetType: 'pace',
          targetMin: 720,
          targetMax: 720,
          inclinePct: 0,
        });
      }
    }
    setSteps((prev) => [...prev, ...batch]);
    setShowRepeatBuilder(false);
    notify(`Inserita serie da ${count} ripetute (${batch.length} blocchi).`);
  };

  return (
    <>
      <section className="card">
        <div className="card-header" style={{ marginBottom: 10 }}>
          <h2 className="card-title">
            <span className="icon-chip">
              <Layers size={16} />
            </span>
            Studio Allenamenti
          </h2>
          <div className="row" style={{ gap: 6, alignItems: 'center' }}>
            {librarySyncAvailable && (
              <span className="env-pill" title="Libreria sincronizzata con Home Assistant">
                ☁️ Sync HA
              </span>
            )}
            <span className="badge badge-pace">
              {steps.length} blocchi · {totalDistanceKm.toFixed(2)} km
            </span>
          </div>
        </div>

        <div className="studio-subtabs" role="tablist">
          <button
            type="button"
            className={`studio-subtab ${subTab === 'library' ? 'active' : ''}`}
            onClick={() => setSubTab('library')}
          >
            <BookOpen size={14} /> Libreria ({savedWorkouts.length})
          </button>
          <button
            type="button"
            className={`studio-subtab ${subTab === 'route' ? 'active' : ''}`}
            onClick={() => setSubTab('route')}
          >
            <Mountain size={14} /> Percorso GPX
          </button>
          <button
            type="button"
            className={`studio-subtab ${subTab === 'text' ? 'active' : ''}`}
            onClick={() => setSubTab('text')}
          >
            <FileText size={14} /> Da Testo
          </button>
          <button
            type="button"
            className={`studio-subtab ${subTab === 'builder' ? 'active' : ''}`}
            onClick={() => setSubTab('builder')}
          >
            <Activity size={14} /> Costruttore
          </button>
          <button
            type="button"
            className={`studio-subtab ${subTab === 'vision' ? 'active' : ''}`}
            onClick={() => setSubTab('vision')}
          >
            <ImagePlus size={14} /> Screenshot AI
          </button>
        </div>

        {statusToast && (
          <div className="alert alert-info" style={{ marginTop: 10, padding: '8px 12px' }}>
            {statusToast}
          </div>
        )}

        {/* SUBTAB 1: LIBRERIA ALLENAMENTI */}
        {subTab === 'library' && (
          <div style={{ marginTop: 12 }}>
            <div className="category-filter-row">
              <button
                type="button"
                className={`category-pill ${catFilter === 'all' ? 'active' : ''}`}
                onClick={() => setCatFilter('all')}
              >
                Tutti ({savedWorkouts.length})
              </button>
              {WORKOUT_CATEGORIES.map((c) => {
                const cnt = savedWorkouts.filter((w) => w.category === c.id).length;
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`category-pill ${catFilter === c.id ? 'active' : ''}`}
                    onClick={() => setCatFilter(c.id)}
                  >
                    <i style={{ background: c.color }} /> {c.label} ({cnt})
                  </button>
                );
              })}
            </div>

            <div className="library-grid">
              {filteredWorkouts.map((w) => {
                const cat = getCategoryMeta(w.category);
                const metrics = estimateWorkoutMetrics(w.steps);
                const isActive = w.id === activeWorkoutId;
                return (
                  <div key={w.id} className={`library-card ${isActive ? 'is-active' : ''}`}>
                    <div className="library-card-head">
                      <span
                        className="library-cat-badge"
                        style={{
                          borderColor: `${cat.color}66`,
                          color: cat.color,
                          background: `${cat.color}1a`,
                        }}
                      >
                        {cat.label}
                      </span>
                      <span className="library-metrics">
                        {metrics.totalDistanceKm.toFixed(2)} km · ~{metrics.estimatedDurationMin} min ·{' '}
                        {w.steps.length} blocchi
                      </span>
                    </div>

                    <div className="library-title">{w.name}</div>
                    {w.notes && <div className="library-notes">{w.notes}</div>}

                    <div className="library-mini-bar" aria-hidden="true">
                      {w.steps.slice(0, 40).map((st) => (
                        <span
                          key={st.id}
                          style={{
                            flex: st.durationType === 'distance' ? Math.max(0.2, st.durationValue) : Math.max(0.2, st.durationValue / 360),
                            background:
                              st.phaseType === 'rest'
                                ? 'rgba(148,163,184,0.35)'
                                : st.phaseType === 'warmup'
                                  ? '#38bdf8'
                                  : st.phaseType === 'cooldown'
                                    ? '#818cf8'
                                    : st.targetType === 'hr_zone'
                                      ? '#10b981'
                                      : '#ff4d2e',
                          }}
                        />
                      ))}
                    </div>

                    <div className="row" style={{ gap: 6, marginTop: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        style={{ flex: 1 }}
                        onClick={() => {
                          onSelectWorkout(w, true);
                        }}
                      >
                        <Play size={13} /> Carica &amp; Corri
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          onSelectWorkout(w, false);
                          setSubTab('builder');
                          notify(`"${w.name}" aperto nel Costruttore.`);
                        }}
                      >
                        Modifica
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        title="Duplica scheda"
                        onClick={() => {
                          onDuplicateWorkout(w);
                          notify(`Duplicato "${w.name}".`);
                        }}
                      >
                        <Copy size={13} />
                      </button>
                      {savedWorkouts.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          title="Elimina scheda"
                          onClick={() => onDeleteWorkout(w.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* SUBTAB 2: PERCORSO GPX & ALTIMETRIA */}
        {subTab === 'route' && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong style={{ fontSize: '0.96rem' }}>{activeRoute.name}</strong>
                <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                  Carica qualsiasi file <code>.gpx</code> (Strava, Garmin, Komoot, Wikiloc) per replicare salite e falsopiani sul tapis.
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <input
                  ref={gpxInputRef}
                  type="file"
                  accept=".gpx,application/gpx+xml,text/xml"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handleLoadGpxFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => gpxInputRef.current?.click()}
                >
                  <Upload size={14} /> Carica file .GPX
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setActiveRoute(ROMA_OSTIA_2024_ROUTE);
                    setRouteStartKm(0);
                    setRouteEndKm(ROMA_OSTIA_2024_ROUTE.totalDistanceKm);
                    setRouteWorkoutName('Roma-Ostia 2024');
                    setGpxError(null);
                  }}
                >
                  <Mountain size={14} /> Roma-Ostia 2024
                </button>
              </div>
            </div>

            {gpxError && <div className="alert alert-error">{gpxError}</div>}

            <div className="profile-kpi-strip" style={{ marginBottom: 0 }}>
              <div className="profile-kpi-pill">
                <span>Tratto selezionato</span>
                <strong>{routePreview.stats.distanceKm.toFixed(2)} km</strong>
              </div>
              <div className="profile-kpi-pill">
                <span>Dislivello D+ / D-</span>
                <strong>
                  +{routePreview.stats.gainM}m / -{routePreview.stats.lossM}m
                </strong>
              </div>
              <div className="profile-kpi-pill">
                <span>Max Tapis · Blocchi</span>
                <strong>
                  {routePreview.stats.maxInclinePct.toFixed(1)}% · {routePreview.stats.blockCount}
                </strong>
              </div>
            </div>

            <RouteElevationPreview
              route={activeRoute}
              startKm={routeStartKm}
              endKm={routeEndKm}
            />

            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRouteStartKm(0);
                  setRouteEndKm(activeRoute.totalDistanceKm);
                }}
              >
                Tutto ({activeRoute.totalDistanceKm.toFixed(1)} km)
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRouteStartKm(0);
                  setRouteEndKm(Math.min(10, activeRoute.totalDistanceKm));
                }}
              >
                Primi 10 km
              </button>
              {activeRoute.name.toLowerCase().includes('roma') && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setRouteStartKm(8);
                    setRouteEndKm(Math.min(16, activeRoute.totalDistanceKm));
                  }}
                >
                  Salita Camping (8–16 km)
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  const s = Math.max(0, Math.round((activeRoute.totalDistanceKm - 10) * 10) / 10);
                  setRouteStartKm(s);
                  setRouteEndKm(activeRoute.totalDistanceKm);
                }}
              >
                Ultimi 10 km
              </button>
            </div>

            <div className="grid-3">
              <div className="field">
                <label>Da km</label>
                <input
                  type="number"
                  className="input"
                  min={0}
                  max={Math.max(0, activeRoute.totalDistanceKm - 0.5)}
                  step={0.5}
                  value={routeStartKm}
                  onChange={(e) => setRouteStartKm(Number(e.target.value) || 0)}
                />
              </div>
              <div className="field">
                <label>A km</label>
                <input
                  type="number"
                  className="input"
                  min={0.5}
                  max={activeRoute.totalDistanceKm}
                  step={0.5}
                  value={routeEndKm}
                  onChange={(e) =>
                    setRouteEndKm(Number(e.target.value) || activeRoute.totalDistanceKm)
                  }
                />
              </div>
              <div className="field">
                <label>Risoluzione tratti</label>
                <select
                  className="select"
                  value={routeSegLenKm}
                  onChange={(e) => setRouteSegLenKm(Number(e.target.value))}
                >
                  <option value={0.3}>Alta (300 m)</option>
                  <option value={0.5}>Bilanciata (500 m)</option>
                  <option value={0.8}>Fluida (800 m)</option>
                </select>
              </div>
            </div>

            <div className="field">
              <label>Modalità controllo velocità durante il percorso</label>
              <div className="route-mode-grid">
                {[
                  { id: 'gap_pace' as const, label: 'Ritmo GAP', sub: 'Adatta in salita' },
                  { id: 'pace' as const, label: 'Ritmo Fisso', sub: 'Passo costante' },
                  { id: 'hr_zone' as const, label: 'Zona FC', sub: 'Auto battiti' },
                  { id: 'incline_only' as const, label: 'Solo Pendenza', sub: 'Velocità libera' },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={`route-mode-btn ${routeGuideMode === m.id ? 'active' : ''}`}
                    onClick={() => setRouteGuideMode(m.id)}
                  >
                    <strong>{m.label}</strong>
                    <span>{m.sub}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid-3">
              {(routeGuideMode === 'pace' || routeGuideMode === 'gap_pace') && (
                <>
                  <div className="field">
                    <label>Ritmo base (min)</label>
                    <input
                      type="number"
                      className="input"
                      min={3}
                      max={11}
                      value={routeBasePaceMin}
                      onChange={(e) => setRouteBasePaceMin(Number(e.target.value) || 5)}
                    />
                  </div>
                  <div className="field">
                    <label>Ritmo base (sec)</label>
                    <input
                      type="number"
                      className="input"
                      min={0}
                      max={59}
                      step={5}
                      value={routeBasePaceSec}
                      onChange={(e) => setRouteBasePaceSec(Number(e.target.value) || 0)}
                    />
                  </div>
                </>
              )}

              {routeGuideMode === 'hr_zone' && (
                <>
                  <div className="field">
                    <label>Zona FC</label>
                    <input
                      className="input"
                      value={routeHrZone}
                      onChange={(e) => setRouteHrZone(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>FC Min–Max (bpm)</label>
                    <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                      <input
                        type="number"
                        className="input"
                        value={routeHrMin}
                        onChange={(e) => setRouteHrMin(Number(e.target.value) || 140)}
                      />
                      <input
                        type="number"
                        className="input"
                        value={routeHrMax}
                        onChange={(e) => setRouteHrMax(Number(e.target.value) || 155)}
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="field">
                <label>Gestione discese (T24c min 0%)</label>
                <select
                  className="select"
                  value={routeDownhillMode}
                  onChange={(e) => setRouteDownhillMode(e.target.value as 'zero' | 'offset1')}
                >
                  <option value="offset1">Piano +1.0% · Discesa 0.0%</option>
                  <option value="zero">Piano 0.0% · Discesa 0.0%</option>
                </select>
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Nome percorso in Libreria</label>
                <input
                  className="input"
                  value={routeWorkoutName}
                  onChange={(e) => setRouteWorkoutName(e.target.value)}
                />
              </div>
              <div className="row" style={{ alignItems: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  disabled={routePreview.steps.length === 0}
                  onClick={() => {
                    onUpdateActiveMeta(
                      routeWorkoutName.trim() || activeRoute.name,
                      'route',
                    );
                    setSteps(routePreview.steps);
                    notify(`Percorso caricato (${routePreview.steps.length} blocchi).`);
                    onGoRun();
                  }}
                >
                  <Play size={15} /> Carica e Vai in Corsa Live
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={routePreview.steps.length === 0}
                  onClick={() => {
                    onSaveWorkout(
                      routeWorkoutName.trim() || activeRoute.name,
                      'route',
                      routePreview.steps,
                      true,
                    );
                    notify('Percorso salvato nella Libreria!');
                  }}
                >
                  <Save size={15} /> Salva
                </button>
              </div>
            </div>
          </div>
        )}

        {/* SUBTAB 3: IMPORTAZIONE DA TESTO DETERMINISTICA */}
        {subTab === 'text' && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="row" style={{ gap: 6, justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setTextInput(EXAMPLE_TEXT_400M)}
                >
                  Esempio 400m
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setTextInput(formatWorkoutToText(steps));
                    setTextWorkoutName(activeWorkoutName);
                    setTextWorkoutCategory(activeWorkoutCategory);
                  }}
                >
                  Importa attivo
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setTextInput('')}
                >
                  Pulisci
                </button>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowSyntaxHelp((v) => !v)}
              >
                <HelpCircle size={13} /> Guida sintassi
              </button>
            </div>

            {showSyntaxHelp && (
              <div className="syntax-help-box">
                <div>
                  <strong>Formato riga:</strong> <code>Nome: Durata @ Target [+Pendenza%]</code>
                </div>
                <div>
                  <strong>Durata:</strong> <code>2km</code>, <code>400m</code>, <code>90s</code>,{' '}
                  <code>10min</code>, <code>1:30</code>
                </div>
                <div>
                  <strong>Target:</strong> <code>4:40</code>, <code>4:30-4:50</code>,{' '}
                  <code>12.5 km/h</code>, <code>Z2 143-153 bpm</code>, <code>camminata</code>
                </div>
                <div>
                  <strong>Blocchi ripetuti:</strong> <code>5x (</code> ...righe... <code>)</code> oppure
                  su una riga <code>3x [500m @ 4:30 + 60s @ camminata]</code>
                </div>
              </div>
            )}

            <textarea
              className="workout-text-editor"
              rows={11}
              spellCheck={false}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Scrivi o incolla qui l'allenamento..."
            />

            {parsedText.errors.length > 0 && (
              <div className="alert alert-warn text-error-list">
                <strong>
                  <AlertTriangle size={14} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                  {parsedText.errors.length} righe da correggere:
                </strong>
                <ul>
                  {parsedText.errors.map((err, i) => (
                    <li key={`${err.line}-${i}`}>
                      <strong>Riga {err.line}:</strong> {err.message} (<code>{err.text}</code>)
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {parsedText.steps.length > 0 && (
              <>
                <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <span className="badge badge-pace">
                    <CheckCircle2 size={13} /> {parsedText.steps.length} blocchi ·{' '}
                    {parsedText.totalDistanceKm.toFixed(2)} km · ~{parsedText.estimatedDurationMin} min
                  </span>
                </div>

                <WorkoutProfileBar
                  steps={parsedText.steps}
                  totalDistanceKm={parsedText.totalDistanceKm}
                />

                <div className="grid-2">
                  <div className="field">
                    <label>Nome scheda</label>
                    <input
                      className="input"
                      value={textWorkoutName}
                      onChange={(e) => setTextWorkoutName(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>Tipologia</label>
                    <select
                      className="select"
                      value={textWorkoutCategory}
                      onChange={(e) => setTextWorkoutCategory(e.target.value as WorkoutCategory)}
                    >
                      {WORKOUT_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="row" style={{ gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                    disabled={parsedText.errors.length > 0}
                    onClick={() => {
                      setSteps(parsedText.steps);
                      onUpdateActiveMeta(textWorkoutName, textWorkoutCategory);
                      onGoRun();
                    }}
                  >
                    <Play size={15} /> Carica e Corri
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={parsedText.errors.length > 0}
                    onClick={() => {
                      onSaveWorkout(textWorkoutName, textWorkoutCategory, parsedText.steps, true);
                      setSteps(parsedText.steps);
                      notify(`Salvato "${textWorkoutName}" in Libreria!`);
                      setSubTab('library');
                    }}
                  >
                    <Save size={15} /> Salva in Libreria
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={parsedText.errors.length > 0}
                    onClick={() => {
                      setSteps(parsedText.steps);
                      onUpdateActiveMeta(textWorkoutName, textWorkoutCategory);
                      setSubTab('builder');
                      notify('Blocchi caricati nel Costruttore.');
                    }}
                  >
                    Apri nel Costruttore
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* SUBTAB 3: COSTRUTTORE RAPIDO */}
        {subTab === 'builder' && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="grid-2">
              <div className="field">
                <label>Nome Allenamento Attivo</label>
                <input
                  className="input"
                  value={activeWorkoutName}
                  onChange={(e) => onUpdateActiveMeta(e.target.value, activeWorkoutCategory)}
                />
              </div>
              <div className="field">
                <label>Tipologia</label>
                <select
                  className="select"
                  value={activeWorkoutCategory}
                  onChange={(e) =>
                    onUpdateActiveMeta(activeWorkoutName, e.target.value as WorkoutCategory)
                  }
                >
                  {WORKOUT_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn btn-success btn-sm"
                onClick={() => {
                  onSaveWorkout(activeWorkoutName, activeWorkoutCategory, steps, false);
                  notify(`Aggiornato "${activeWorkoutName}" in Libreria.`);
                }}
              >
                <Save size={14} /> Salva in Libreria
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onSaveWorkout(`${activeWorkoutName} (copia)`, activeWorkoutCategory, steps, true);
                  notify('Salvato come nuova scheda in Libreria.');
                }}
              >
                <Copy size={14} /> Salva come nuovo
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setTextInput(formatWorkoutToText(steps));
                  setTextWorkoutName(activeWorkoutName);
                  setTextWorkoutCategory(activeWorkoutCategory);
                  setSubTab('text');
                }}
              >
                <FileText size={14} /> Esporta Testo
              </button>
            </div>

            <WorkoutProfileBar steps={steps} totalDistanceKm={totalDistanceKm} />

            {/* Quick Add + Repeat Series */}
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowRepeatBuilder((v) => !v)}
              >
                <Repeat size={14} /> + Serie Ripetuta (×N)
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => addQuickStep('warmup')}
              >
                <Plus size={13} /> Riscaldamento
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => addQuickStep('pace')}
              >
                <Plus size={13} /> Corsa Ritmo
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => addQuickStep('hr')}
              >
                <Plus size={13} /> Corsa FC
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => addQuickStep('rest')}
              >
                <Plus size={13} /> Recupero
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => addQuickStep('cooldown')}
              >
                <Plus size={13} /> Defaticamento
              </button>
            </div>

            {showRepeatBuilder && (
              <div className="repeat-builder-box">
                <div className="card-header" style={{ marginBottom: 8 }}>
                  <strong style={{ fontSize: '0.88rem', color: '#7dd3fc' }}>
                    Generatore Serie Ripetuta
                  </strong>
                </div>
                <div className="grid-3">
                  <div className="field">
                    <label>Ripetizioni (×N)</label>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={30}
                      value={repCount}
                      onChange={(e) => setRepCount(Number(e.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label>Tipo Lavoro</label>
                    <select
                      className="select"
                      value={repWorkDurType}
                      onChange={(e) =>
                        setRepWorkDurType(e.target.value as 'distance' | 'time')
                      }
                    >
                      <option value="distance">Distanza (km)</option>
                      <option value="time">Tempo (sec)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>
                      {repWorkDurType === 'distance' ? 'Distanza (km)' : 'Durata (sec)'}
                    </label>
                    <input
                      className="input"
                      type="number"
                      step={repWorkDurType === 'distance' ? '0.05' : '10'}
                      value={repWorkDurType === 'distance' ? repWorkDistKm : repWorkTimeSec}
                      onChange={(e) =>
                        repWorkDurType === 'distance'
                          ? setRepWorkDistKm(Number(e.target.value))
                          : setRepWorkTimeSec(Number(e.target.value))
                      }
                    />
                  </div>
                </div>

                <div className="grid-3" style={{ marginTop: 8 }}>
                  <div className="field">
                    <label>Target Lavoro</label>
                    <select
                      className="select"
                      value={repWorkTargetType}
                      onChange={(e) =>
                        setRepWorkTargetType(e.target.value as 'pace' | 'hr_zone')
                      }
                    >
                      <option value="pace">Ritmo (sec/km)</option>
                      <option value="hr_zone">Zona FC (bpm)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>
                      {repWorkTargetType === 'pace'
                        ? `Min (${formatPace(repWorkPaceMin)})`
                        : 'FC Min'}
                    </label>
                    <input
                      className="input"
                      type="number"
                      value={repWorkTargetType === 'pace' ? repWorkPaceMin : repWorkHrMin}
                      onChange={(e) =>
                        repWorkTargetType === 'pace'
                          ? setRepWorkPaceMin(Number(e.target.value))
                          : setRepWorkHrMin(Number(e.target.value))
                      }
                    />
                  </div>
                  <div className="field">
                    <label>
                      {repWorkTargetType === 'pace'
                        ? `Max (${formatPace(repWorkPaceMax)})`
                        : 'FC Max'}
                    </label>
                    <input
                      className="input"
                      type="number"
                      value={repWorkTargetType === 'pace' ? repWorkPaceMax : repWorkHrMax}
                      onChange={(e) =>
                        repWorkTargetType === 'pace'
                          ? setRepWorkPaceMax(Number(e.target.value))
                          : setRepWorkHrMax(Number(e.target.value))
                      }
                    />
                  </div>
                </div>

                <div className="grid-3" style={{ marginTop: 8 }}>
                  <div className="field">
                    <label>Pendenza (%)</label>
                    <input
                      className="input"
                      type="number"
                      step="0.5"
                      min={0}
                      max={12}
                      value={repWorkIncline}
                      onChange={(e) => setRepWorkIncline(Number(e.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label>Recupero (sec, 0=nessuno)</label>
                    <input
                      className="input"
                      type="number"
                      step="10"
                      min={0}
                      value={repRestSec}
                      onChange={(e) => setRepRestSec(Number(e.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label>Etichetta Recupero</label>
                    <input
                      className="input"
                      value={repRestLabel}
                      onChange={(e) => setRepRestLabel(e.target.value)}
                    />
                  </div>
                </div>

                <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setShowRepeatBuilder(false)}
                  >
                    Annulla
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={insertRepeatSeries}
                  >
                    Inserisci {repCount}× Serie
                  </button>
                </div>
              </div>
            )}

            <div className="step-list">
              {steps.map((step, idx) => (
                <div
                  key={step.id}
                  className={`step-card ${
                    step.phaseType === 'warmup'
                      ? 'warmup'
                      : step.phaseType === 'cooldown'
                        ? 'cooldown'
                        : step.targetType === 'hr_zone'
                          ? 'hr'
                          : ''
                  }`}
                >
                  <div className="step-top">
                    <div className="row" style={{ alignItems: 'center', gap: 8 }}>
                      <span className="step-index-pill">#{idx + 1}</span>
                      <input
                        className="input"
                        style={{ width: 160, padding: '5px 8px', fontWeight: 600 }}
                        value={step.label}
                        onChange={(e) => updateStep(step.id, { label: e.target.value })}
                      />
                      <span
                        className={`badge ${
                          step.targetType === 'pace' ? 'badge-pace' : 'badge-hr'
                        }`}
                      >
                        {step.targetType === 'pace' ? 'Ritmo' : step.zoneName || 'Zona FC'}
                      </span>
                    </div>

                    <div className="row" style={{ gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => moveStep(idx, -1)}
                        disabled={idx === 0}
                        title="Sposta su"
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => moveStep(idx, 1)}
                        disabled={idx === steps.length - 1}
                        title="Sposta giù"
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => duplicateStep(idx)}
                        title="Duplica blocco"
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => setSteps((p) => p.filter((s) => s.id !== step.id))}
                        title="Elimina"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  <div className="grid-2">
                    <div className="field">
                      <label>Avanzamento</label>
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <select
                          className="select"
                          value={step.durationType}
                          onChange={(e) =>
                            updateStep(step.id, {
                              durationType: e.target.value as 'distance' | 'time',
                              durationValue: e.target.value === 'distance' ? 0.5 : 300,
                            })
                          }
                        >
                          <option value="distance">Distanza (km)</option>
                          <option value="time">Tempo (sec)</option>
                        </select>
                        <input
                          className="input"
                          type="number"
                          step={step.durationType === 'distance' ? '0.05' : '10'}
                          value={step.durationValue}
                          onChange={(e) =>
                            updateStep(step.id, { durationValue: Number(e.target.value) })
                          }
                        />
                      </div>
                    </div>

                    <div className="field">
                      <label>Tipo Target &amp; Pendenza %</label>
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <select
                          className="select"
                          value={step.targetType}
                          onChange={(e) =>
                            updateStep(step.id, {
                              targetType: e.target.value as 'pace' | 'hr_zone',
                              targetMin: e.target.value === 'pace' ? 330 : 143,
                              targetMax: e.target.value === 'pace' ? 360 : 153,
                            })
                          }
                        >
                          <option value="pace">Ritmo (sec/km)</option>
                          <option value="hr_zone">Zona FC (bpm)</option>
                        </select>
                        <input
                          className="input"
                          style={{ width: 78 }}
                          type="number"
                          step="0.5"
                          min={0}
                          max={12}
                          title="Pendenza %"
                          value={step.inclinePct ?? 0}
                          onChange={(e) =>
                            updateStep(step.id, { inclinePct: Number(e.target.value) })
                          }
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid-2">
                    <div className="field">
                      <label>
                        {step.targetType === 'pace'
                          ? `Min / Veloce (${formatPace(step.targetMin)})`
                          : 'FC Min (bpm)'}
                      </label>
                      <input
                        className="input"
                        type="number"
                        value={step.targetMin}
                        onChange={(e) =>
                          updateStep(step.id, { targetMin: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>
                        {step.targetType === 'pace'
                          ? `Max / Lento (${formatPace(step.targetMax)})`
                          : 'FC Max (bpm)'}
                      </label>
                      <input
                        className="input"
                        type="number"
                        value={step.targetMax}
                        onChange={(e) =>
                          updateStep(step.id, { targetMax: Number(e.target.value) })
                        }
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="row" style={{ marginTop: 8, justifyContent: 'space-between' }}>
              <div className="row" style={{ gap: 8 }}>
                {ttsSettings.provider === 'elevenlabs' &&
                  ttsSettings.elevenLabsApiKey.trim() &&
                  safety.voiceFeedback && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={ttsBusy}
                      onClick={async () => {
                        setTtsBusy(true);
                        try {
                          const res = await precacheWorkoutAudio(steps, ttsSettings);
                          setTtsStatusMsg(
                            `Pre-caricati ${res.generated} nuovi clip (${res.fromCache} già in cache, ${res.creditsSpent} crediti).`,
                          );
                          await refreshTtsStats();
                        } catch (err) {
                          setTtsStatusMsg((err as Error).message);
                        } finally {
                          setTtsBusy(false);
                        }
                      }}
                    >
                      <Volume2 size={16} />
                      {workoutTtsEstimate && workoutTtsEstimate.toGenerate === 0
                        ? 'Audio in cache'
                        : `Pre-carica audio (~${workoutTtsEstimate?.estimatedCredits ?? 0} cr)`}
                    </button>
                  )}
                <button type="button" className="btn btn-secondary" onClick={onGoSim}>
                  <TrendingUp size={16} /> Simula
                </button>
              </div>
              <button type="button" className="btn btn-primary" onClick={onGoRun}>
                <Play size={16} /> Prepara &amp; Avvia Corsa
              </button>
            </div>
          </div>
        )}

        {/* SUBTAB 4: SCREENSHOT VISION AI */}
        {subTab === 'vision' && (
          <div style={{ marginTop: 12 }}>
            <div
              className="upload-zone"
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  setSelectedFiles(files);
                  setParseError(null);
                }}
              />
              <Upload size={24} color="#ff5722" style={{ marginBottom: 6 }} />
              <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>
                {selectedFiles.length > 0
                  ? `${selectedFiles.length} screenshot selezionati`
                  : 'Tocca per caricare 1 o più screenshot'}
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: 4 }}>
                Prompt potenziato per sequenze numerate e blocchi Ripeti xN (Runna / Garmin / Zepp)
              </div>
            </div>

            {selectedFiles.length > 0 && (
              <div className="row" style={{ marginTop: 12, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={parsing}
                  onClick={async () => {
                    const ok = await onAnalyzeScreenshots();
                    if (ok) {
                      setSubTab('builder');
                      notify('Screenshot estratti! Controlla i blocchi nel Costruttore.');
                    }
                  }}
                >
                  <Sparkles size={16} />
                  {parsing ? 'Analisi Vision AI in corso...' : 'Estrai blocchi con Vision AI'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setSelectedFiles([])}
                >
                  Pulisci
                </button>
              </div>
            )}

            {parseError && (
              <div className="alert alert-warn" style={{ marginTop: 12 }}>
                <strong>Attenzione:</strong> {parseError}
              </div>
            )}

            {!aiSettings.apiKey && (
              <div className="alert alert-info" style={{ marginTop: 12 }}>
                Per estrarre screenshot con AI inserisci una API Key (Gemini o OpenAI) in{' '}
                <strong
                  style={{ cursor: 'pointer', textDecoration: 'underline' }}
                  onClick={onGoSettings}
                >
                  Impostazioni
                </strong>
                . Oppure usa <strong>Da Testo</strong> senza nessuna chiave!
              </div>
            )}
          </div>
        )}
      </section>
    </>
  );
}
