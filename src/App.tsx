import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bluetooth,
  BluetoothConnected,
  Bot,
  CheckCircle2,
  Download,
  Hand,
  Heart,
  Home,
  ImagePlus,
  Lightbulb,
  Lock,
  LogOut,
  Maximize2,
  Minimize2,
  Mountain,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings,
  SkipForward,
  Snowflake,
  Sparkles,
  Square,
  Thermometer,
  Trash2,
  TrendingUp,
  Upload,
  Volume2,
  Zap,
} from 'lucide-react';
import type {
  AiSettings,
  CoachAiAnalysis,
  ElevenLabsVoiceOption,
  HaEntityOption,
  HaLightSnapshot,
  HaRoomLiveState,
  HaRoomSettings,
  HrSample,
  LiveTelemetryPoint,
  LogEntry,
  SafetySettings,
  TreadmillTelemetry,
  TtsSettings,
  TtsUsageStats,
  WorkoutSessionRecord,
  WorkoutStep,
  ZoneKey,
} from './types/workout';
import { FtmsTreadmillClient } from './services/ftmsBluetooth';
import { TreadmillSimulator } from './services/treadmillSimulator';
import {
  LORENZO_400M_INTERVALS_WORKOUT,
  parseWorkoutScreenshots,
  testGeminiApiKey,
} from './services/visionParser';
import {
  DEFAULT_ZONE_START_SPEEDS,
  clamp,
  computeNextHrControlAdjustment,
  computeSmoothedHrAndTrend,
  computeTargetSpeedForPaceStep,
  formatDuration,
  formatPace,
  getFeedForwardSpeedForHrStep,
  inferZoneKey,
  playTransitionBeep,
  roundToHalf,
  roundToOneDecimal,
} from './services/hrController';
import {
  DEFAULT_ELEVENLABS_VOICES,
  DEFAULT_TTS_SETTINGS,
  buildStepCueText,
  clearTtsAudioCache,
  estimateWorkoutTtsCost,
  fetchUserElevenLabsVoices,
  getCachedAudioCount,
  getTtsUsage,
  precacheWorkoutAudio,
  speakCue,
  unlockAudioForMobile,
} from './services/ttsService';
import { SimulationView } from './components/SimulationView';
import {
  AmbientHaloCanvas,
  InclineRampGraphic,
  LiveHrGauge,
  LiveTelemetryChart,
  WorkoutProfileBar,
  WorkoutTimelineStrip,
  type VisualAuraState,
} from './components/LiveVisuals';
import { CoachStudioView } from './components/CoachStudioView';
import {
  buildSessionRecord,
  createSessionFromSimulation,
  loadWorkoutHistory,
  saveWorkoutHistory,
} from './services/coachAnalyzer';
import {
  DEFAULT_HA_SETTINGS,
  checkHaStatus,
  controlHaClimate,
  controlHaMedia,
  fetchHaEntities,
  fetchHaRoomState,
  publishHaTreadmillTelemetry,
  restoreHaLight,
  syncHaZoneLight,
  type HaBridgeStatus,
} from './services/haBridge';

type Tab = 'workout' | 'run' | 'simulation' | 'coach' | 'settings';

const DEFAULT_SAFETY: SafetySettings = {
  minSpeedKmh: 4.5,
  maxSpeedKmh: 15.0,
  defaultHrStartSpeedKmh: 10.1,
  zoneStartSpeeds: { ...DEFAULT_ZONE_START_SPEEDS },
  adaptiveZoneMemory: true,
  paceStrategy: 'center',
  hrCheckIntervalSec: 8,
  hrSpeedStepKmh: 0.2,
  coldStartWindowSec: 120,
  hrTrendBrakeBpmPer10s: 2.5,
  enableInclineAssist: true,
  baseInclinePct: 0.0,
  maxInclinePct: 3.0,
  coldStartInclineBoostPct: 2.0,
  voiceFeedback: true,
};

const DEFAULT_AI: AiSettings = {
  provider: 'gemini',
  apiKey: '',
  model: 'gemini-3.8-flash',
};

function loadStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function loadSafetySettings(): SafetySettings {
  try {
    const raw = localStorage.getItem('tc_safety_settings_v2');
    if (!raw) return DEFAULT_SAFETY;
    const parsed = JSON.parse(raw) as Partial<SafetySettings>;
    return {
      ...DEFAULT_SAFETY,
      ...parsed,
      zoneStartSpeeds: {
        ...DEFAULT_SAFETY.zoneStartSpeeds,
        ...(parsed.zoneStartSpeeds || {}),
      },
    };
  } catch {
    return DEFAULT_SAFETY;
  }
}

export function App() {
  const [tab, setTab] = useState<Tab>('workout');
  const [steps, setSteps] = useState<WorkoutStep[]>(() => {
    try {
      if (!localStorage.getItem('tc_autoload_400m_20261203')) {
        localStorage.setItem('tc_autoload_400m_20261203', '1');
        localStorage.setItem('tc_workout_steps', JSON.stringify(LORENZO_400M_INTERVALS_WORKOUT));
        return LORENZO_400M_INTERVALS_WORKOUT;
      }
      const raw = localStorage.getItem('tc_workout_steps');
      return raw ? (JSON.parse(raw) as WorkoutStep[]) : LORENZO_400M_INTERVALS_WORKOUT;
    } catch {
      return LORENZO_400M_INTERVALS_WORKOUT;
    }
  });

  const [safety, setSafety] = useState<SafetySettings>(loadSafetySettings);
  const [aiSettings, setAiSettings] = useState<AiSettings>(() =>
    loadStored('tc_ai_settings', DEFAULT_AI),
  );
  const [ttsSettings, setTtsSettings] = useState<TtsSettings>(() =>
    loadStored('tc_tts_settings_v1', DEFAULT_TTS_SETTINGS),
  );
  const [ttsUsage, setTtsUsage] = useState<TtsUsageStats>(() => getTtsUsage());
  const [cachedAudioCount, setCachedAudioCount] = useState<number>(0);
  const [ttsVoices, setTtsVoices] = useState<ElevenLabsVoiceOption[]>(DEFAULT_ELEVENLABS_VOICES);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [ttsStatusMsg, setTtsStatusMsg] = useState<string | null>(null);
  const [workoutTtsEstimate, setWorkoutTtsEstimate] = useState<{
    totalCues: number;
    alreadyCached: number;
    toGenerate: number;
    estimatedCredits: number;
  } | null>(null);

  // Screenshot upload & Gemini key test state
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [geminiTesting, setGeminiTesting] = useState(false);
  const [geminiTestStatus, setGeminiTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Telemetry & device state
  const [telemetry, setTelemetry] = useState<TreadmillTelemetry>({
    connected: false,
    deviceName: 'Nessun dispositivo',
    source: 'none',
    speedKmh: 0,
    totalDistanceM: 0,
    elapsedTimeS: 0,
    heartRateBpm: 0,
    inclinationPct: 0,
    status: 'idle',
  });

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [simTimeScale, setSimTimeScale] = useState<number>(1);
  const [liveSamples, setLiveSamples] = useState<LiveTelemetryPoint[]>([]);
  const [workoutHistory, setWorkoutHistory] = useState<WorkoutSessionRecord[]>(() =>
    loadWorkoutHistory(),
  );
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [haSettings, setHaSettings] = useState<HaRoomSettings>(() =>
    loadStored('tc_ha_settings_v1', DEFAULT_HA_SETTINGS),
  );
  const [haStatus, setHaStatus] = useState<HaBridgeStatus | null>(null);
  const [haEntities, setHaEntities] = useState<HaEntityOption[]>([]);
  const [haLive, setHaLive] = useState<HaRoomLiveState | null>(null);
  const [haBusy, setHaBusy] = useState(false);
  const [haMsg, setHaMsg] = useState<string | null>(null);
  const [autoControlEnabled, setAutoControlEnabled] = useState<boolean>(true);

  // Workout execution state
  const [workoutActive, setWorkoutActive] = useState(false);
  const [workoutPaused, setWorkoutPaused] = useState(false);
  const [workoutCompleted, setWorkoutCompleted] = useState(false);
  const [currentStepIdx, setCurrentStepIdx] = useState(0);
  const [stepStartDistM, setStepStartDistM] = useState(0);
  const [stepStartTimeS, setStepStartTimeS] = useState(0);
  const [commandedSpeedKmh, setCommandedSpeedKmh] = useState(0);
  const [commandedInclinePct, setCommandedInclinePct] = useState(0);
  const [hrStatusMsg, setHrStatusMsg] = useState<string>('In attesa avvio');
  const [hrCountdownSec, setHrCountdownSec] = useState<number>(safety.hrCheckIntervalSec);
  const [hrTrendBpmPer10s, setHrTrendBpmPer10s] = useState<number>(0);

  // Refs for closed-loop PD + adaptive memory
  const hrSamplesRef = useRef<HrSample[]>([]);
  const learnedZoneSpeedsRef = useRef<Partial<Record<ZoneKey, number>>>({});
  const stableZoneTicksRef = useRef<number>(0);
  const workoutElapsedSecRef = useRef<number>(0);
  const lastResumeWorkoutSecRef = useRef<number | null>(null);
  const liveSamplesRef = useRef<LiveTelemetryPoint[]>([]);
  const sessionStartedAtRef = useRef<string>(new Date().toISOString());
  const haLightSnapshotRef = useRef<HaLightSnapshot | undefined>(undefined);
  const lastSyncedLightStateRef = useRef<VisualAuraState | null>(null);
  const autoCoolTriggeredRef = useRef<boolean>(false);
  const envSamplesRef = useRef<Array<{ tempC?: number; humidityPct?: number; co2Ppm?: number }>>([]);
  const autoControlRef = useRef<boolean>(true);
  const haAutoLoadedRef = useRef<boolean>(false);

  const addLog = useCallback(
    (message: string, level: LogEntry['level'] = 'info') => {
      const timestamp = new Date().toLocaleTimeString('it-IT', { hour12: false });
      setLogs((prev) => [
        { id: `${Date.now()}-${Math.random()}`, timestamp, message, level },
        ...prev.slice(0, 49),
      ]);
    },
    [],
  );

  const handleTelemetry = useCallback((partial: Partial<TreadmillTelemetry>) => {
    setTelemetry((prev) => ({ ...prev, ...partial }));
  }, []);

  const ftmsRef = useRef<FtmsTreadmillClient | null>(null);
  const simRef = useRef<TreadmillSimulator | null>(null);

  if (!ftmsRef.current) {
    ftmsRef.current = new FtmsTreadmillClient(handleTelemetry, addLog);
  }
  if (!simRef.current) {
    simRef.current = new TreadmillSimulator(handleTelemetry, addLog);
  }

  // Persist settings & steps
  useEffect(() => {
    localStorage.setItem('tc_workout_steps', JSON.stringify(steps));
  }, [steps]);

  useEffect(() => {
    localStorage.setItem('tc_safety_settings_v2', JSON.stringify(safety));
  }, [safety]);

  useEffect(() => {
    localStorage.setItem('tc_ai_settings', JSON.stringify(aiSettings));
  }, [aiSettings]);

  useEffect(() => {
    localStorage.setItem('tc_tts_settings_v1', JSON.stringify(ttsSettings));
  }, [ttsSettings]);

  useEffect(() => {
    saveWorkoutHistory(workoutHistory);
  }, [workoutHistory]);

  useEffect(() => {
    localStorage.setItem('tc_ha_settings_v1', JSON.stringify(haSettings));
  }, [haSettings]);

  useEffect(() => {
    void checkHaStatus().then((st) => setHaStatus(st));
  }, []);

  useEffect(() => {
    if (
      !haStatus?.reachable ||
      !haSettings.enabled ||
      haSettings.tempEntityId ||
      haAutoLoadedRef.current
    ) {
      return;
    }
    haAutoLoadedRef.current = true;
    void fetchHaEntities()
      .then((list) => {
        setHaEntities(list);
        const pick = (pred: (e: HaEntityOption) => boolean) =>
          list.find((e) => /camera da letto|hue color/i.test(e.name) && pred(e))?.entityId ||
          list.find(pred)?.entityId ||
          '';
        setHaSettings((p) => ({
          ...p,
          tempEntityId:
            p.tempEntityId ||
            pick((e) => e.domain === 'sensor' && e.deviceClass === 'temperature'),
          humidityEntityId:
            p.humidityEntityId ||
            pick((e) => e.domain === 'sensor' && e.deviceClass === 'humidity'),
          co2EntityId:
            p.co2EntityId ||
            pick((e) => e.domain === 'sensor' && e.deviceClass === 'carbon_dioxide'),
          lightEntityId:
            p.lightEntityId || pick((e) => e.domain === 'light' && Boolean(e.supportsColor)),
          climateEntityId:
            p.climateEntityId || pick((e) => e.domain === 'climate'),
          mediaEntityId:
            p.mediaEntityId || pick((e) => e.domain === 'media_player'),
        }));
      })
      .catch(() => {});
  }, [haSettings.enabled, haSettings.tempEntityId, haStatus?.reachable]);

  useEffect(() => {
    if (!haStatus?.reachable || !haSettings.enabled) return;
    let cancelled = false;
    const poll = async () => {
      const state = await fetchHaRoomState(haSettings);
      if (cancelled || !state) return;
      setHaLive(state);
      if (workoutActive) {
        envSamplesRef.current.push({
          tempC: state.tempC,
          humidityPct: state.humidityPct,
          co2Ppm: state.co2Ppm,
        });
      }
    };
    void poll();
    const id = window.setInterval(() => {
      void poll();
    }, 12000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [haSettings, haStatus?.reachable, workoutActive]);

  const lastHaTelemetryPushRef = useRef<{ ts: number; sig: string }>({ ts: 0, sig: '' });
  useEffect(() => {
    if (!haStatus?.reachable || !haSettings.enabled) return;
    const liveStatus: 'idle' | 'running' | 'paused' = !telemetry.connected
      ? 'idle'
      : workoutActive && workoutPaused
        ? 'paused'
        : workoutActive || telemetry.status === 'running' || telemetry.speedKmh >= 0.5
          ? 'running'
          : telemetry.status === 'paused'
            ? 'paused'
            : 'idle';
    const speedKmh = Number(telemetry.speedKmh.toFixed(1));
    const inclinePct = Number(telemetry.inclinationPct.toFixed(1));
    const sig = `${liveStatus}|${inclinePct}`;
    const now = Date.now();
    const prev = lastHaTelemetryPushRef.current;
    if (sig === prev.sig && now - prev.ts < 2000) return;

    lastHaTelemetryPushRef.current = { ts: now, sig };
    const stepLabel = steps[currentStepIdx]?.label || '';
    void publishHaTreadmillTelemetry({
      status: liveStatus,
      speedKmh,
      inclinePct,
      heartRateBpm: Math.round(telemetry.heartRateBpm),
      paceLabel: telemetry.speedKmh > 0.5 ? `${formatPace(3600 / telemetry.speedKmh)}/km` : '--',
      distanceKm: Number((telemetry.totalDistanceM / 1000).toFixed(2)),
      elapsedS: Math.round(telemetry.elapsedTimeS),
      stepLabel,
    });
  }, [
    haStatus?.reachable,
    haSettings.enabled,
    telemetry.connected,
    telemetry.status,
    telemetry.speedKmh,
    telemetry.inclinationPct,
    telemetry.heartRateBpm,
    telemetry.totalDistanceM,
    telemetry.elapsedTimeS,
    workoutActive,
    workoutPaused,
    steps,
    currentStepIdx,
  ]);

  const refreshTtsStats = useCallback(async () => {
    setTtsUsage(getTtsUsage());
    const count = await getCachedAudioCount();
    setCachedAudioCount(count);
    const est = await estimateWorkoutTtsCost(steps, ttsSettings);
    setWorkoutTtsEstimate({
      totalCues: est.totalCues,
      alreadyCached: est.alreadyCached,
      toGenerate: est.toGenerate,
      estimatedCredits: est.estimatedCredits,
    });
  }, [steps, ttsSettings]);

  useEffect(() => {
    void refreshTtsStats();
  }, [refreshTtsStats, tab]);

  // Screen Wake Lock while workout is active
  useEffect(() => {
    let wakeLock: { release: () => Promise<void> } | null = null;
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (workoutActive && nav.wakeLock) {
      nav.wakeLock
        .request('screen')
        .then((wl) => {
          wakeLock = wl;
        })
        .catch(() => {});
    }
    return () => {
      wakeLock?.release().catch(() => {});
    };
  }, [workoutActive]);

  const sendSpeedCommand = useCallback(
    async (speed: number) => {
      const safeSpeed = roundToOneDecimal(clamp(speed, safety.minSpeedKmh, safety.maxSpeedKmh));
      setCommandedSpeedKmh(safeSpeed);
      if (telemetry.source === 'ftms') {
        await ftmsRef.current?.setTargetSpeed(safeSpeed);
      } else if (telemetry.source === 'simulator') {
        simRef.current?.setTargetSpeed(safeSpeed);
      }
    },
    [safety.maxSpeedKmh, safety.minSpeedKmh, telemetry.source],
  );

  const sendInclineCommand = useCallback(
    async (inclinePct: number) => {
      const safeIncline = roundToHalf(clamp(inclinePct, safety.baseInclinePct, safety.maxInclinePct));
      setCommandedInclinePct(safeIncline);
      if (telemetry.source === 'ftms') {
        await ftmsRef.current?.setTargetInclination(safeIncline);
      } else if (telemetry.source === 'simulator') {
        simRef.current?.setTargetInclination(safeIncline);
      }
    },
    [safety.baseInclinePct, safety.maxInclinePct, telemetry.source],
  );

  const sendStartCommand = useCallback(async () => {
    if (telemetry.source === 'ftms') {
      await ftmsRef.current?.startOrResume();
    } else if (telemetry.source === 'simulator') {
      simRef.current?.startOrResume();
    }
  }, [telemetry.source]);

  const sendPauseCommand = useCallback(async () => {
    if (telemetry.source === 'ftms') {
      await ftmsRef.current?.pause();
    } else if (telemetry.source === 'simulator') {
      simRef.current?.pause();
    }
  }, [telemetry.source]);

  const sendStopCommand = useCallback(async () => {
    if (telemetry.source === 'ftms') {
      await ftmsRef.current?.stop();
    } else if (telemetry.source === 'simulator') {
      simRef.current?.stop();
    }
  }, [telemetry.source]);

  const latestTelemetryRef = useRef(telemetry);
  latestTelemetryRef.current = telemetry;
  const commandedSpeedRef = useRef(commandedSpeedKmh);
  commandedSpeedRef.current = commandedSpeedKmh;
  const commandedInclineRef = useRef(commandedInclinePct);
  commandedInclineRef.current = commandedInclinePct;

  const applyStepTarget = useCallback(
    async (step: WorkoutStep, elapsedWorkoutSec: number) => {
      stableZoneTicksRef.current = 0;
      const stepBaseIncline = roundToHalf(
        clamp(step.inclinePct ?? safety.baseInclinePct, safety.baseInclinePct, safety.maxInclinePct),
      );

      if (step.targetType === 'pace') {
        const targetKmh = computeTargetSpeedForPaceStep(step, safety.paceStrategy, safety);
        await sendSpeedCommand(targetKmh);
        await sendInclineCommand(stepBaseIncline);
        setHrStatusMsg(`Ritmo fisso: ${targetKmh.toFixed(1)} km/h`);
      } else {
        const ffSpeed = getFeedForwardSpeedForHrStep(step, safety, learnedZoneSpeedsRef.current);
        await sendSpeedCommand(ffSpeed);

        const isColdStart = elapsedWorkoutSec <= safety.coldStartWindowSec;
        const currHr = latestTelemetryRef.current.heartRateBpm;
        const lowBpm = Math.min(step.targetMin, step.targetMax);
        let targetIncline = stepBaseIncline;
        if (safety.enableInclineAssist && (isColdStart || (currHr > 0 && currHr < lowBpm - 6))) {
          targetIncline = roundToHalf(
            clamp(
              stepBaseIncline + safety.coldStartInclineBoostPct,
              safety.baseInclinePct,
              safety.maxInclinePct,
            ),
          );
        }
        await sendInclineCommand(targetIncline);

        setHrCountdownSec(safety.hrCheckIntervalSec);
        setHrStatusMsg(
          `Feed-Forward ${ffSpeed.toFixed(1)} km/h · Pendenza ${targetIncline.toFixed(1)}%`,
        );
      }
    },
    [safety, sendInclineCommand, sendSpeedCommand],
  );

  const startWorkout = async () => {
    if (!steps.length || !telemetry.connected) return;
    unlockAudioForMobile();
    setWorkoutCompleted(false);
    setCurrentStepIdx(0);
    setStepStartDistM(telemetry.totalDistanceM);
    setStepStartTimeS(telemetry.elapsedTimeS);
    workoutElapsedSecRef.current = 0;
    hrSamplesRef.current =
      telemetry.heartRateBpm > 0 ? [{ timeSec: 0, bpm: telemetry.heartRateBpm }] : [];
    liveSamplesRef.current = [];
    setLiveSamples([]);
    sessionStartedAtRef.current = new Date().toISOString();
    envSamplesRef.current = [];
    autoCoolTriggeredRef.current = false;
    lastSyncedLightStateRef.current = null;
    if (haStatus?.reachable && haSettings.enabled && haSettings.lightSyncEnabled && haSettings.lightEntityId) {
      haLightSnapshotRef.current = haLive?.lightSnapshot;
    } else {
      haLightSnapshotRef.current = undefined;
    }
    learnedZoneSpeedsRef.current = {};
    stableZoneTicksRef.current = 0;
    lastResumeWorkoutSecRef.current = null;
    setHrTrendBpmPer10s(0);
    setWorkoutPaused(false);
    setWorkoutActive(true);
    setTelemetry((prev) => ({ ...prev, status: 'running' }));

    const first = steps[0];
    await sendStartCommand();
    await applyStepTarget(first, 0);
    playTransitionBeep(880, 180);
    void speakCue(
      `Allenamento avviato. ${buildStepCueText(first)}`,
      safety.voiceFeedback,
      ttsSettings,
      addLog,
    ).then(() => refreshTtsStats());
    addLog(`Allenamento avviato: ${steps.length} blocchi`, 'info');
  };

  const pauseOrResumeWorkout = async () => {
    if (!workoutPaused) {
      setWorkoutPaused(true);
      await sendPauseCommand();
      playTransitionBeep(520, 140);
      void speakCue(
        'Allenamento in pausa.',
        safety.voiceFeedback,
        ttsSettings,
        addLog,
      );
      addLog('Allenamento in pausa', 'warn');
    } else {
      unlockAudioForMobile();
      hrSamplesRef.current = [];
      lastResumeWorkoutSecRef.current = workoutElapsedSecRef.current;
      setHrCountdownSec(safety.hrCheckIntervalSec);
      setWorkoutPaused(false);
      setTelemetry((prev) => ({ ...prev, status: 'running' }));
      await sendStartCommand();
      if (commandedSpeedKmh > 0) {
        await sendSpeedCommand(commandedSpeedKmh);
      }
      await sendInclineCommand(commandedInclinePct);
      playTransitionBeep(880, 160);
      void speakCue(
        'Allenamento ripreso.',
        safety.voiceFeedback,
        ttsSettings,
        addLog,
      );
      addLog('Allenamento ripreso (protezione post-pausa 45s)', 'info');
    }
  };

  const finalizeAndSaveSession = useCallback(
    (completed: boolean) => {
      const recorded = liveSamplesRef.current;
      if (recorded.length < 2) return;
      const envPts = envSamplesRef.current;
      const avgOf = (vals: number[]) =>
        vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : undefined;
      const avgTempC = avgOf(envPts.map((e) => e.tempC).filter((v): v is number => v !== undefined));
      const avgHumidityPct = avgOf(
        envPts.map((e) => e.humidityPct).filter((v): v is number => v !== undefined),
      );
      const avgCo2Ppm = avgOf(envPts.map((e) => e.co2Ppm).filter((v): v is number => v !== undefined));
      const environment =
        avgTempC !== undefined || avgHumidityPct !== undefined || avgCo2Ppm !== undefined
          ? { avgTempC, avgHumidityPct, avgCo2Ppm }
          : undefined;

      const record = buildSessionRecord({
        startedAt: sessionStartedAtRef.current,
        deviceName: telemetry.deviceName || 'Adidas T24c',
        source: telemetry.source === 'simulator' ? 'simulator' : 'ftms',
        completed,
        steps,
        samples: recorded,
        environment,
      });
      setWorkoutHistory((prev) => [record, ...prev].slice(0, 15));
      setSelectedSessionId(record.id);
      addLog(
        `Sessione salvata (${record.distanceKm.toFixed(2)} km, ${record.avgHrBpm || '--'} bpm)`,
        'info',
      );
    },
    [addLog, steps, telemetry.deviceName, telemetry.source],
  );

  const stopWorkout = async () => {
    setWorkoutPaused(false);
    setWorkoutActive(false);
    finalizeAndSaveSession(false);
    if (haSettings.lightEntityId && haLightSnapshotRef.current) {
      void restoreHaLight(haSettings.lightEntityId, haLightSnapshotRef.current);
      haLightSnapshotRef.current = undefined;
    }
    await sendInclineCommand(safety.baseInclinePct);
    await sendStopCommand();
    playTransitionBeep(440, 250);
    void speakCue(
      'Allenamento terminato.',
      safety.voiceFeedback,
      ttsSettings,
      addLog,
    ).then(() => refreshTtsStats());
    addLog('Allenamento fermato dall’utente', 'warn');
  };

  const toggleAutoControl = useCallback(async () => {
    const next = !autoControlRef.current;
    autoControlRef.current = next;
    setAutoControlEnabled(next);

    if (!next) {
      setHrStatusMsg('Controllo automatico SOSPESO — guida manuale libera');
      addLog('Controllo automatico tapis SOSPESO (guida manuale libera)', 'warn');
      return;
    }

    lastResumeWorkoutSecRef.current = workoutElapsedSecRef.current;
    setHrCountdownSec(3);
    const activeStep = steps[currentStepIdx];
    const t = latestTelemetryRef.current;

    if (workoutActive && !workoutPaused && activeStep) {
      if (activeStep.targetType === 'hr_zone') {
        if (t.speedKmh > 0) setCommandedSpeedKmh(t.speedKmh);
        setCommandedInclinePct(t.inclinationPct);
      } else {
        await applyStepTarget(activeStep, workoutElapsedSecRef.current);
      }
    }
    setHrStatusMsg('Controllo automatico RIPRESO');
    addLog('Controllo automatico tapis RIPRESO', 'info');
  }, [addLog, applyStepTarget, currentStepIdx, steps, workoutActive, workoutPaused]);

  const advanceToStep = useCallback(
    async (nextIdx: number) => {
      if (nextIdx >= steps.length) {
        setWorkoutPaused(false);
        setWorkoutActive(false);
        setWorkoutCompleted(true);
        finalizeAndSaveSession(true);
        if (haSettings.lightEntityId && haLightSnapshotRef.current) {
          void restoreHaLight(haSettings.lightEntityId, haLightSnapshotRef.current);
          haLightSnapshotRef.current = undefined;
        }
        await sendInclineCommand(safety.baseInclinePct);
        await sendStopCommand();
        playTransitionBeep(1046, 300);
        void speakCue(
          'Allenamento completato! Ottimo lavoro.',
          safety.voiceFeedback,
          ttsSettings,
          addLog,
        ).then(() => refreshTtsStats());
        addLog('Tutti i blocchi completati!', 'info');
        return;
      }

      const nextStep = steps[nextIdx];
      setCurrentStepIdx(nextIdx);
      setStepStartDistM(telemetry.totalDistanceM);
      setStepStartTimeS(telemetry.elapsedTimeS);

      if (autoControlRef.current) {
        await applyStepTarget(nextStep, workoutElapsedSecRef.current);
      } else {
        addLog(`Blocco ${nextIdx + 1}/${steps.length} avviato in GUIDA MANUALE`, 'warn');
      }

      playTransitionBeep(880, 180);
      void speakCue(
        buildStepCueText(nextStep),
        safety.voiceFeedback,
        ttsSettings,
        addLog,
      ).then(() => refreshTtsStats());
      addLog(`Passaggio al blocco ${nextIdx + 1}/${steps.length}: ${nextStep.label}`, 'info');
    },
    [
      addLog,
      applyStepTarget,
      finalizeAndSaveSession,
      haSettings.lightEntityId,
      refreshTtsStats,
      safety.baseInclinePct,
      safety.voiceFeedback,
      sendInclineCommand,
      sendStopCommand,
      steps,
      telemetry.elapsedTimeS,
      telemetry.totalDistanceM,
      ttsSettings,
    ],
  );

  // Collect HR samples whenever telemetry updates during active run
  useEffect(() => {
    if (!workoutActive || workoutPaused || telemetry.heartRateBpm <= 0) return;
    const tSec =
      telemetry.source === 'simulator'
        ? telemetry.elapsedTimeS
        : workoutElapsedSecRef.current;
    const samples = hrSamplesRef.current;
    const last = samples[samples.length - 1];
    if (!last || tSec > last.timeSec) {
      samples.push({ timeSec: tSec, bpm: telemetry.heartRateBpm });
      if (samples.length > 40) samples.shift();
    } else {
      samples[samples.length - 1] = { timeSec: last.timeSec, bpm: telemetry.heartRateBpm };
    }
    const { trendBpmPer10s } = computeSmoothedHrAndTrend(samples);
    setHrTrendBpmPer10s(trendBpmPer10s);
  }, [telemetry.elapsedTimeS, telemetry.heartRateBpm, telemetry.source, workoutActive, workoutPaused]);

  // Check block completion on telemetry updates
  useEffect(() => {
    if (!workoutActive || workoutPaused) return;
    const step = steps[currentStepIdx];
    if (!step) return;

    if (step.durationType === 'distance') {
      const doneKm = (telemetry.totalDistanceM - stepStartDistM) / 1000;
      if (doneKm >= step.durationValue) {
        void advanceToStep(currentStepIdx + 1);
      }
    } else {
      const doneS = telemetry.elapsedTimeS - stepStartTimeS;
      if (doneS >= step.durationValue) {
        void advanceToStep(currentStepIdx + 1);
      }
    }
  }, [
    advanceToStep,
    currentStepIdx,
    stepStartDistM,
    stepStartTimeS,
    steps,
    telemetry.elapsedTimeS,
    telemetry.totalDistanceM,
    workoutActive,
    workoutPaused,
  ]);

  // Closed-loop PD + Feed-Forward + Incline-Assist HR Zone controller tick
  useEffect(() => {
    if (!workoutActive || workoutPaused) return;
    const step = steps[currentStepIdx];

    const timer = window.setInterval(() => {
      const timeStep = telemetry.source === 'simulator' ? simTimeScale : 1;
      workoutElapsedSecRef.current += timeStep;

      const t = latestTelemetryRef.current;
      if (t.heartRateBpm > 0) {
        const tSec = t.source === 'simulator' ? t.elapsedTimeS : workoutElapsedSecRef.current;
        const samples = hrSamplesRef.current;
        const last = samples[samples.length - 1];
        if (!last || tSec > last.timeSec) {
          samples.push({ timeSec: tSec, bpm: t.heartRateBpm });
          if (samples.length > 40) samples.shift();
        }
      }

      if (step) {
        const pt: LiveTelemetryPoint = {
          timeSec: t.source === 'simulator' ? t.elapsedTimeS : workoutElapsedSecRef.current,
          distanceM: t.totalDistanceM,
          heartRateBpm: t.heartRateBpm,
          speedKmh: t.speedKmh,
          inclinePct: t.inclinationPct,
          stepIdx: currentStepIdx,
          stepLabel: step.label,
          targetType: step.targetType,
          targetMin: step.targetMin,
          targetMax: step.targetMax,
        };
        liveSamplesRef.current = [...liveSamplesRef.current, pt];
        setLiveSamples(liveSamplesRef.current);
      }

      if (!step || step.targetType !== 'hr_zone') return;
      if (!autoControlRef.current) return;

      setHrCountdownSec((prev) => {
        const nextVal = prev - timeStep;
        if (nextVal > 0) return nextVal;

        const currSpeed =
          commandedSpeedRef.current > 0
            ? commandedSpeedRef.current
            : t.speedKmh || safety.defaultHrStartSpeedKmh;
        const currIncline = commandedInclineRef.current;
        const stepBaseIncline = roundToHalf(
          clamp(step.inclinePct ?? safety.baseInclinePct, safety.baseInclinePct, safety.maxInclinePct),
        );
        const ffSpeed = getFeedForwardSpeedForHrStep(step, safety, learnedZoneSpeedsRef.current);
        const { smoothedBpm, trendBpmPer10s: trend } = computeSmoothedHrAndTrend(
          hrSamplesRef.current.length
            ? hrSamplesRef.current
            : [{ timeSec: workoutElapsedSecRef.current, bpm: t.heartRateBpm }],
        );
        setHrTrendBpmPer10s(trend);

        const secSinceResume =
          lastResumeWorkoutSecRef.current !== null
            ? workoutElapsedSecRef.current - lastResumeWorkoutSecRef.current
            : undefined;

        const result = computeNextHrControlAdjustment({
          currentSpeedKmh: currSpeed,
          currentInclinePct: currIncline,
          stepBaseInclinePct: stepBaseIncline,
          zoneFeedForwardSpeedKmh: ffSpeed,
          smoothedBpm: smoothedBpm || t.heartRateBpm,
          trendBpmPer10s: trend,
          minBpm: step.targetMin,
          maxBpm: step.targetMax,
          elapsedWorkoutSec: workoutElapsedSecRef.current,
          secSinceResume,
          safety,
        });

        setHrStatusMsg(result.reason);
        if (result.speedChanged) {
          void sendSpeedCommand(result.nextSpeedKmh);
        }
        if (result.inclineChanged) {
          void sendInclineCommand(result.nextInclinePct);
        }
        if (result.speedChanged || result.inclineChanged) {
          addLog(`Controllo FC: ${result.reason}`, 'info');
        }

        if (result.inZoneStable && currIncline <= stepBaseIncline + 0.1) {
          stableZoneTicksRef.current += 1;
          const zKey = inferZoneKey(step);
          if (safety.adaptiveZoneMemory && zKey && stableZoneTicksRef.current >= 2) {
            learnedZoneSpeedsRef.current[zKey] = result.nextSpeedKmh;
          }
        } else {
          stableZoneTicksRef.current = 0;
        }

        return safety.hrCheckIntervalSec;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [
    addLog,
    currentStepIdx,
    safety,
    sendInclineCommand,
    sendSpeedCommand,
    simTimeScale,
    steps,
    telemetry.source,
    workoutActive,
    workoutPaused,
  ]);

  // Screenshot parsing handler
  const handleAnalyzeScreenshots = async () => {
    setParseError(null);
    setParsing(true);
    try {
      const extracted = await parseWorkoutScreenshots(selectedFiles, aiSettings);
      setSteps(extracted);
      addLog(`Estratti ${extracted.length} blocchi dagli screenshot`, 'info');
    } catch (err) {
      setParseError((err as Error).message);
    } finally {
      setParsing(false);
    }
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= steps.length) return;
    const copy = [...steps];
    const [removed] = copy.splice(idx, 1);
    copy.splice(target, 0, removed);
    setSteps(copy);
  };

  const updateStep = (id: string, patch: Partial<WorkoutStep>) => {
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const addEmptyStep = () => {
    setSteps((prev) => [
      ...prev,
      {
        id: `manual-${Date.now()}`,
        phaseType: 'run',
        label: 'Corsa',
        durationType: 'distance',
        durationValue: 0.5,
        targetType: 'hr_zone',
        targetMin: 143,
        targetMax: 153,
        zoneName: 'Zona 2',
      },
    ]);
  };

  const totalDistanceKm = useMemo(
    () =>
      steps
        .filter((s) => s.durationType === 'distance')
        .reduce((acc, s) => acc + s.durationValue, 0),
    [steps],
  );

  const currentStep = steps[currentStepIdx];
  const nextStep = steps[currentStepIdx + 1];

  const stepProgress = useMemo(() => {
    if (!currentStep) return { pct: 0, remainingLabel: '--' };
    if (currentStep.durationType === 'distance') {
      const doneKm = Math.max(0, (telemetry.totalDistanceM - stepStartDistM) / 1000);
      const remKm = Math.max(0, currentStep.durationValue - doneKm);
      const pct = Math.min(100, (doneKm / Math.max(0.01, currentStep.durationValue)) * 100);
      return { pct, remainingLabel: `${remKm.toFixed(2)} km` };
    }
    const doneS = Math.max(0, telemetry.elapsedTimeS - stepStartTimeS);
    const remS = Math.max(0, currentStep.durationValue - doneS);
    const pct = Math.min(100, (doneS / Math.max(1, currentStep.durationValue)) * 100);
    return { pct, remainingLabel: formatDuration(remS) };
  }, [currentStep, stepStartDistM, stepStartTimeS, telemetry.elapsedTimeS, telemetry.totalDistanceM]);

  const hrZoneBadgeClass = useMemo(() => {
    if (!currentStep || currentStep.targetType !== 'hr_zone' || telemetry.heartRateBpm <= 0) {
      return 'in-zone';
    }
    if (telemetry.heartRateBpm < currentStep.targetMin) return 'low';
    if (telemetry.heartRateBpm > currentStep.targetMax) return 'high';
    return 'in-zone';
  }, [currentStep, telemetry.heartRateBpm]);

  const updateZoneSpeed = (zone: ZoneKey, value: number) => {
    setSafety((p) => ({
      ...p,
      zoneStartSpeeds: {
        ...p.zoneStartSpeeds,
        [zone]: value,
      },
    }));
  };

  const ambientVisualState: VisualAuraState =
    tab === 'run' && workoutCompleted
      ? 'in-zone'
      : tab === 'run' && currentStep?.targetType === 'hr_zone' && telemetry.heartRateBpm > 0
        ? hrZoneBadgeClass
        : 'pace';

  // Sync Hue RGB light with live HR zone state
  useEffect(() => {
    if (
      !workoutActive ||
      !haStatus?.reachable ||
      !haSettings.enabled ||
      !haSettings.lightSyncEnabled ||
      !haSettings.lightEntityId
    ) {
      return;
    }
    if (lastSyncedLightStateRef.current === ambientVisualState) return;
    lastSyncedLightStateRef.current = ambientVisualState;
    void syncHaZoneLight(
      haSettings.lightEntityId,
      ambientVisualState,
      haSettings.lightBrightnessPct,
    );
  }, [
    ambientVisualState,
    haSettings.enabled,
    haSettings.lightBrightnessPct,
    haSettings.lightEntityId,
    haSettings.lightSyncEnabled,
    haStatus?.reachable,
    workoutActive,
  ]);

  // Optional auto-cooling climate trigger when room or HR exceeds threshold
  useEffect(() => {
    if (
      !workoutActive ||
      autoCoolTriggeredRef.current ||
      !haStatus?.reachable ||
      !haSettings.enabled ||
      !haSettings.autoCoolEnabled ||
      !haSettings.climateEntityId
    ) {
      return;
    }
    const hotRoom =
      haLive?.tempC !== undefined && haLive.tempC >= haSettings.autoCoolTempC;
    const highHr =
      telemetry.heartRateBpm > 0 && telemetry.heartRateBpm >= haSettings.autoCoolHrBpm;
    if (hotRoom || highHr) {
      autoCoolTriggeredRef.current = true;
      void controlHaClimate(haSettings.climateEntityId, 'on', 'fan_only');
      addLog(
        `Clima Home Assistant attivato (${hotRoom ? `${haLive?.tempC?.toFixed(1)}°C` : `${telemetry.heartRateBpm} bpm`})`,
        'info',
      );
    }
  }, [
    addLog,
    haLive?.tempC,
    haSettings.autoCoolEnabled,
    haSettings.autoCoolHrBpm,
    haSettings.autoCoolTempC,
    haSettings.climateEntityId,
    haSettings.enabled,
    haStatus?.reachable,
    telemetry.heartRateBpm,
    workoutActive,
  ]);

  const isWorkoutPaused = workoutActive && workoutPaused;
  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const syncFs = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const root = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    const bodyEl = document.body as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };

    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      try {
        if (doc.exitFullscreen) await doc.exitFullscreen();
        else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
      } catch {
        // ignore exit errors
      }
      return;
    }

    const attempts: Array<() => Promise<void> | void> = [];
    if (root.requestFullscreen) {
      attempts.push(() => root.requestFullscreen({ navigationUI: 'hide' }));
      attempts.push(() => root.requestFullscreen());
    }
    if (bodyEl.requestFullscreen) {
      attempts.push(() => bodyEl.requestFullscreen());
    }
    if (root.webkitRequestFullscreen) {
      attempts.push(() => root.webkitRequestFullscreen!());
    }

    for (const run of attempts) {
      try {
        await run();
        return;
      } catch {
        // try next fallback
      }
    }
    addLog('Schermo intero bloccato da questo browser/iframe: usa F11 o apri fuori da iframe.', 'warn');
  }, [addLog]);

  // Anti-running-while-paused watchdog: alerts user if belt keeps moving > 1.5 km/h while workout is paused
  useEffect(() => {
    if (!isWorkoutPaused || telemetry.speedKmh < 1.5) return;
    let firstTimer: number | null = null;
    let repeatId: number | null = null;

    const triggerAlert = () => {
      playTransitionBeep(620, 220);
      void speakCue(
        "Attenzione: l'allenamento è in pausa. Tocca Riprendi.",
        safety.voiceFeedback,
        ttsSettings,
        addLog,
      );
    };

    firstTimer = window.setTimeout(() => {
      triggerAlert();
      repeatId = window.setInterval(triggerAlert, 25000);
    }, 12000);

    return () => {
      if (firstTimer !== null) window.clearTimeout(firstTimer);
      if (repeatId !== null) window.clearInterval(repeatId);
    };
  }, [isWorkoutPaused, telemetry.speedKmh, safety.voiceFeedback, ttsSettings, addLog]);

  return (
    <>
      <AmbientHaloCanvas
        visualState={ambientVisualState}
        heartRateBpm={telemetry.heartRateBpm}
        active={tab === 'run' && telemetry.connected}
      />
      <div className={`app-shell aura-${ambientVisualState}`}>
        <header className="topbar">
          <div className="brand">
            <div className="brand-emblem" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                <path
                  d="M3 13h3.2l2.3-6.5L12.1 18l2.6-7.2 1.8 2.2H21"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div className="brand-text">
              <h1>
                Treadmill Coach
                <span
                  className={`status-chip ${
                    isWorkoutPaused ? 'paused' : telemetry.connected ? 'live' : ''
                  }`}
                >
                  {isWorkoutPaused
                    ? '⏸ PAUSA'
                    : telemetry.connected
                      ? telemetry.source === 'simulator'
                        ? 'SIM'
                        : 'LIVE'
                      : 'STANDBY'}
                </span>
              </h1>
              <div className="brand-sub">
                <span className={`brand-dot ${telemetry.connected ? 'online' : ''}`} />
                <span>
                  {telemetry.connected
                    ? `${telemetry.deviceName} · ${
                        isWorkoutPaused
                          ? 'PAUSA'
                          : workoutActive
                            ? 'IN CORSA'
                            : telemetry.status.toUpperCase()
                      }`
                    : 'Adidas T24c · Pronto'}
                </span>
              </div>
            </div>
          </div>
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'nowrap' }}>
            {haStatus?.reachable && haSettings.enabled && haLive?.tempC !== undefined && (
              <span className="env-pill-lg" title="Temperatura e umidità camera (Home Assistant)">
                <Thermometer size={13} color="#ff9f1c" /> {haLive.tempC.toFixed(1)}°C
                {haLive.humidityPct !== undefined ? ` · ${Math.round(haLive.humidityPct)}%` : ''}
              </span>
            )}
            <button
              type="button"
              className={`btn btn-sm fs-toggle-btn ${isFullscreen ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? 'Esci da schermo intero' : 'Schermo intero'}
              aria-label="Attiva o disattiva schermo intero"
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              <span className="fs-btn-label">{isFullscreen ? 'Esci' : 'Fullscreen'}</span>
            </button>
            {tab !== 'run' && (
              <button className="btn btn-primary btn-sm" onClick={() => setTab('run')}>
                <Play size={13} /> Corsa
              </button>
            )}
          </div>
        </header>

      <main className="main-content">
        {/* TAB 1: WORKOUT SETUP & SCREENSHOT PARSER */}
        {tab === 'workout' && (
          <>
            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip">
                    <ImagePlus size={16} />
                  </span>
                  Carica Screenshot Allenamento
                </h2>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setSteps(LORENZO_400M_INTERVALS_WORKOUT);
                    setParseError(null);
                  }}
                >
                  <Sparkles size={14} /> Carica Ripetute 400m
                </button>
              </div>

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
                  Supporta allenamenti lunghi su più schermate con deduplicazione automatica
                </div>
              </div>

              {selectedFiles.length > 0 && (
                <div className="row" style={{ marginTop: 12, alignItems: 'center' }}>
                  <button
                    className="btn btn-primary"
                    disabled={parsing}
                    onClick={handleAnalyzeScreenshots}
                  >
                    <Sparkles size={16} />
                    {parsing ? 'Analisi Vision AI in corso...' : 'Estrai blocchi con Vision AI'}
                  </button>
                  <button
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
                  Per estrarre automaticamente nuovi screenshot inserisci una API Key (Gemini o OpenAI) in{' '}
                  <strong style={{ cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setTab('settings')}>
                    Impostazioni
                  </strong>
                  . Puoi comunque testare subito con il tuo allenamento precaricato!
                </div>
              )}
            </section>

            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip cyan">
                    <Activity size={16} />
                  </span>
                  Blocchi Allenamento ({steps.length})
                </h2>
                <span className="badge">
                  {totalDistanceKm.toFixed(2)} km
                </span>
              </div>

              <WorkoutProfileBar steps={steps} totalDistanceKm={totalDistanceKm} />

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
                          className="btn btn-secondary btn-sm"
                          onClick={() => moveStep(idx, -1)}
                          disabled={idx === 0}
                          title="Sposta su"
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => moveStep(idx, 1)}
                          disabled={idx === steps.length - 1}
                          title="Sposta giù"
                        >
                          <ArrowDown size={13} />
                        </button>
                        <button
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
                        <label>Tipo Target</label>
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

              <div className="row" style={{ marginTop: 14, justifyContent: 'space-between' }}>
                <button className="btn btn-secondary" onClick={addEmptyStep}>
                  <Plus size={16} /> Aggiungi blocco
                </button>
                <div className="row" style={{ gap: 8 }}>
                  {ttsSettings.provider === 'elevenlabs' &&
                    ttsSettings.elevenLabsApiKey.trim() &&
                    safety.voiceFeedback && (
                      <button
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
                  <button className="btn btn-secondary" onClick={() => setTab('simulation')}>
                    <TrendingUp size={16} /> Simula
                  </button>
                  <button className="btn btn-primary" onClick={() => setTab('run')}>
                    <Play size={16} /> Prepara &amp; Avvia Corsa
                  </button>
                </div>
              </div>
            </section>
          </>
        )}

        {/* TAB 2: LIVE RUNNER HUD */}
        {tab === 'run' && (
          <>
            <div className="connection-strip">
              <div className="connection-strip-left">
                {telemetry.connected ? (
                  <BluetoothConnected size={16} color="#10e17d" />
                ) : (
                  <Bluetooth size={16} color="#38bdf8" />
                )}
                <span>
                  {telemetry.connected
                    ? `${telemetry.deviceName} (${telemetry.source.toUpperCase()})`
                    : 'Connessione FTMS'}
                </span>
              </div>

              {haStatus?.reachable && haSettings.enabled && (
                <div className="env-pills-row">
                  {haLive?.tempC !== undefined && (
                    <span className="env-pill" title="Temperatura stanza (Home Assistant)">
                      <Thermometer size={11} color="#ff9f1c" /> {haLive.tempC.toFixed(1)}°C
                    </span>
                  )}
                  {haLive?.humidityPct !== undefined && (
                    <span className="env-pill" title="Umidità stanza">
                      💧 {Math.round(haLive.humidityPct)}%
                    </span>
                  )}
                  {haLive?.co2Ppm !== undefined && (
                    <span
                      className={`env-pill ${haLive.co2Ppm >= 1200 ? 'warn' : ''}`}
                      title="Qualità aria CO₂"
                    >
                      CO₂ {Math.round(haLive.co2Ppm)}
                    </span>
                  )}
                  {haSettings.mediaEntityId && (
                    <span className="ha-mini-controls">
                      <button
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '4px 7px' }}
                        title="Play / Pausa speaker stanza"
                        onClick={() =>
                          void controlHaMedia(haSettings.mediaEntityId, 'play_pause')
                        }
                      >
                        <Music size={12} />
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '4px 7px' }}
                        title="Brano successivo"
                        onClick={() => void controlHaMedia(haSettings.mediaEntityId, 'next')}
                      >
                        <SkipForward size={12} />
                      </button>
                    </span>
                  )}
                  {haSettings.climateEntityId && (
                    <button
                      className={`btn btn-sm ${
                        haLive?.climateState && haLive.climateState !== 'off'
                          ? 'btn-success'
                          : 'btn-secondary'
                      }`}
                      style={{ padding: '4px 8px' }}
                      title="Clima / Ventilazione stanza"
                      onClick={() => {
                        const isOn = Boolean(haLive?.climateState && haLive.climateState !== 'off');
                        void controlHaClimate(
                          haSettings.climateEntityId,
                          isOn ? 'off' : 'on',
                          'fan_only',
                        );
                      }}
                    >
                      <Snowflake size={12} />
                    </button>
                  )}
                </div>
              )}

              <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                {!telemetry.connected ? (
                  <>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() =>
                        ftmsRef.current?.connectTreadmill().catch((e) => {
                          addLog((e as Error).message, 'error');
                        })
                      }
                    >
                      <Bluetooth size={14} /> Connetti T24c
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setSimTimeScale(1);
                        simRef.current?.setTimeScale(1);
                        simRef.current?.connect();
                      }}
                    >
                      <Zap size={14} /> Simulatore
                    </button>
                  </>
                ) : (
                  <>
                    {telemetry.source === 'ftms' && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          ftmsRef.current?.connectDirectHeartRateStrap().catch((e) => {
                            addLog((e as Error).message, 'error');
                          })
                        }
                      >
                        <Heart size={13} /> Fascia BLE
                      </button>
                    )}
                    {telemetry.source === 'simulator' && (
                      <div className="row" style={{ gap: 4, alignItems: 'center' }}>
                        {[1, 5, 10].map((s) => (
                          <button
                            key={s}
                            className={`btn btn-sm ${simTimeScale === s ? 'btn-primary' : 'btn-secondary'}`}
                            onClick={() => {
                              setSimTimeScale(s);
                              simRef.current?.setTimeScale(s);
                            }}
                          >
                            {s}x
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => {
                        setWorkoutPaused(false);
                        setWorkoutActive(false);
                        if (telemetry.source === 'ftms') ftmsRef.current?.disconnect();
                        if (telemetry.source === 'simulator') simRef.current?.disconnect();
                      }}
                    >
                      Disconnetti
                    </button>
                  </>
                )}
              </div>
            </div>

            {isInIframe && (
              <div className="iframe-bt-banner">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <AlertTriangle size={16} color="#fbbf24" style={{ flexShrink: 0 }} />
                  <span>
                    Aperto dentro <strong>iframe Home Assistant</strong>: Web Bluetooth è bloccato dal browser.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => window.open(window.location.href, '_blank', 'noopener,noreferrer')}
                >
                  ⚡ Apri fuori da iframe (Attiva Bluetooth)
                </button>
              </div>
            )}

            {!ftmsRef.current?.isSupported() && (
              <div className="alert alert-warn" style={{ padding: '7px 11px', fontSize: '0.78rem' }}>
                Web Bluetooth non rilevato su questo browser: usa il <strong>Simulatore</strong> qui o{' '}
                <strong>Chrome Android (HTTPS)</strong>.
              </div>
            )}

            {isWorkoutPaused && (
              <div className="paused-hero-banner" role="alert">
                <div className="paused-hero-copy">
                  <div className="paused-hero-title">⏸ ALLENAMENTO IN PAUSA</div>
                  <div className="paused-hero-sub">
                    {telemetry.speedKmh >= 1.5
                      ? `⚠️ IL NASTRO STA CORRENDO A ${telemetry.speedKmh.toFixed(1)} km/h — AVANZAMENTO BLOCCHI E CONTROLLO AUTOMATICO FERMI!`
                      : 'Avanzamento blocchi e controllo automatico sospesi'}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn paused-resume-btn"
                  onClick={pauseOrResumeWorkout}
                >
                  <Play size={18} /> RIPRENDI ALLENAMENTO
                </button>
              </div>
            )}

            {workoutCompleted && (
              <div
                className="connection-strip"
                style={{
                  borderColor: 'rgba(16, 225, 125, 0.5)',
                  background: 'rgba(16, 225, 125, 0.12)',
                }}
              >
                <div className="connection-strip-left">
                  <CheckCircle2 size={18} color="#10e17d" />
                  <span>
                    Allenamento completato · {(telemetry.totalDistanceM / 1000).toFixed(2)} km ·{' '}
                    {formatDuration(telemetry.elapsedTimeS)}
                  </span>
                </div>
                <button className="btn btn-success btn-sm" onClick={() => setTab('coach')}>
                  <Download size={13} /> Esporta &amp; Coach AI
                </button>
              </div>
            )}

            {/* Current Step Cockpit HUD */}
            {currentStep && (
              <section
                className={`card cockpit-card ${
                  isWorkoutPaused
                    ? 'state-paused'
                    : currentStep.targetType === 'hr_zone' && telemetry.heartRateBpm > 0
                      ? `state-${hrZoneBadgeClass}`
                      : 'state-pace'
                }`}
              >
                <div className="cockpit-header-bar">
                  <h2 className="card-title cockpit-step-title">{currentStep.label}</h2>
                  <div className="cockpit-header-stats">
                    <div className="cockpit-stat-item">
                      <span className="cockpit-stat-label">BLOCCO</span>
                      <span className="cockpit-stat-value">
                        {currentStepIdx + 1}/{steps.length}
                      </span>
                    </div>
                    <div className="cockpit-stat-item">
                      <span className="cockpit-stat-label">DISTANZA</span>
                      <span className="cockpit-stat-value">
                        {(telemetry.totalDistanceM / 1000).toFixed(2)}
                        <span>km</span>
                      </span>
                    </div>
                    <div className="cockpit-stat-item">
                      <span className="cockpit-stat-label">TEMPO</span>
                      <span className="cockpit-stat-value">
                        {formatDuration(telemetry.elapsedTimeS)}
                      </span>
                    </div>
                  </div>
                  <div className="row cockpit-header-badges">
                    {haStatus?.reachable && haSettings.enabled && haLive?.tempC !== undefined && (
                      <span className="env-pill-lg" title="Temperatura stanza (Home Assistant)">
                        <Thermometer size={13} color="#ff9f1c" /> {haLive.tempC.toFixed(1)}°C
                      </span>
                    )}
                    <span
                      className={`badge ${
                        currentStep.targetType === 'pace' ? 'badge-pace' : 'badge-hr'
                      }`}
                    >
                      {currentStep.targetType === 'pace'
                        ? `Ritmo ${formatPace(currentStep.targetMin)}–${formatPace(currentStep.targetMax)}`
                        : `${currentStep.zoneName || 'Zona FC'} · ${currentStep.targetMin}–${currentStep.targetMax}`}
                    </span>
                  </div>
                </div>

                <WorkoutTimelineStrip
                  steps={steps}
                  currentStepIdx={currentStepIdx}
                  currentStepProgressPct={stepProgress.pct}
                  nextStepLabel={nextStep?.label}
                />

                {/* Split Center Stage: BPM Gauge LEFT + Overlaid Red HR / Blue Speed Chart RIGHT */}
                <div className="cockpit-hero-stage">
                  <LiveHrGauge
                    step={currentStep}
                    heartRateBpm={telemetry.heartRateBpm}
                    speedKmh={telemetry.speedKmh}
                    hrTrendBpmPer10s={hrTrendBpmPer10s}
                    hrZoneBadgeClass={hrZoneBadgeClass}
                    stepProgressPct={stepProgress.pct}
                    remainingLabel={stepProgress.remainingLabel}
                    workoutActive={workoutActive}
                    isPaused={isWorkoutPaused}
                  />
                  <LiveTelemetryChart
                    samples={liveSamples}
                    activeStep={currentStep}
                    compact
                  />
                </div>

                {/* 3-Column Strip: Speed (left) | LARGE Pace Hero Box (center) | Incline (right) */}
                <div className="cockpit-tiles-3">
                  <div className="control-tile">
                    <div className="tile-head">
                      <span className="tile-label">
                        <Activity size={13} color="#38bdf8" /> Velocità
                      </span>
                      <span className="tile-meta">
                        Tgt {commandedSpeedKmh > 0 ? `${commandedSpeedKmh.toFixed(1)}` : '--'}
                      </span>
                    </div>
                    <div className="tile-value">
                      {telemetry.speedKmh.toFixed(1)}
                      <span>km/h</span>
                    </div>
                    <div className="tile-stepper">
                      <button
                        className="stepper-btn"
                        disabled={!telemetry.connected}
                        onClick={() =>
                          void sendSpeedCommand(
                            (commandedSpeedKmh || telemetry.speedKmh || 9.5) - 0.2,
                          )
                        }
                      >
                        -0.2
                      </button>
                      <button
                        className="stepper-btn"
                        disabled={!telemetry.connected}
                        onClick={() =>
                          void sendSpeedCommand(
                            (commandedSpeedKmh || telemetry.speedKmh || 9.5) + 0.2,
                          )
                        }
                      >
                        +0.2
                      </button>
                    </div>
                  </div>

                  <div className="pace-hero-tile">
                    <span className="tile-label" style={{ color: '#7dd3fc' }}>
                      Passo Attuale · Blocco {Math.round(stepProgress.pct)}%
                    </span>
                    <div className="pace-hero-val">
                      {telemetry.speedKmh > 0.5
                        ? formatPace(3600 / telemetry.speedKmh)
                        : "--'--\""}
                      <span>/km</span>
                    </div>
                    <div className="pace-hero-meta">
                      <span>
                        Resta: <strong style={{ color: 'var(--text)' }}>{stepProgress.remainingLabel}</strong>
                      </span>
                      <span>
                        Tot: <strong style={{ color: 'var(--text)' }}>{(telemetry.totalDistanceM / 1000).toFixed(2)} km</strong>
                      </span>
                    </div>
                  </div>

                  <div className="control-tile">
                    <div className="tile-head">
                      <span className="tile-label">
                        <Mountain size={13} color="#ff9f1c" /> Pendenza
                      </span>
                      <span className="tile-meta">Tgt {commandedInclinePct.toFixed(1)}%</span>
                    </div>
                    <div className="tile-main-row">
                      <div className="tile-value">
                        {telemetry.inclinationPct.toFixed(1)}
                        <span>%</span>
                      </div>
                      <InclineRampGraphic inclinePct={telemetry.inclinationPct} />
                    </div>
                    <div className="tile-stepper">
                      <button
                        className="stepper-btn"
                        disabled={!telemetry.connected}
                        onClick={() => void sendInclineCommand(commandedInclinePct - 0.5)}
                      >
                        -0.5%
                      </button>
                      <button
                        className="stepper-btn"
                        disabled={!telemetry.connected}
                        onClick={() => void sendInclineCommand(commandedInclinePct + 0.5)}
                      >
                        +0.5%
                      </button>
                    </div>
                  </div>
                </div>

                {currentStep.targetType === 'hr_zone' && (
                  <div className={`hr-status-pill ${hrZoneBadgeClass}`} style={{ marginTop: 10 }}>
                    <span>{hrStatusMsg}</span>
                    {workoutActive && autoControlEnabled && (
                      <span className="countdown-pill">Check {hrCountdownSec}s</span>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  className={`auto-control-toggle ${!autoControlEnabled ? 'is-manual' : ''}`}
                  onClick={() => void toggleAutoControl()}
                >
                  <span className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'nowrap' }}>
                    {autoControlEnabled ? <Zap size={17} /> : <Hand size={17} />}
                    <span>
                      {autoControlEnabled
                        ? 'Controllo App ATTIVO — Tocca per guida manuale'
                        : 'GUIDA MANUALE LIBERA — Tocca per riprendere Controllo App'}
                    </span>
                  </span>
                  <span className="toggle-state-pill">
                    {autoControlEnabled ? 'AUTO' : 'MANUALE'}
                  </span>
                </button>

                <div className="row" style={{ marginTop: 12 }}>
                  {!workoutActive ? (
                    <button
                      className="btn btn-primary btn-lg"
                      style={{ flex: 1 }}
                      disabled={!telemetry.connected || steps.length === 0}
                      onClick={startWorkout}
                    >
                      <Play size={18} /> Avvia Allenamento
                    </button>
                  ) : (
                    <>
                      <button
                        className="btn btn-secondary btn-lg"
                        style={{ flex: 1 }}
                        onClick={pauseOrResumeWorkout}
                      >
                        {!workoutPaused ? (
                          <>
                            <Pause size={18} /> Pausa
                          </>
                        ) : (
                          <>
                            <Play size={18} /> Riprendi
                          </>
                        )}
                      </button>
                      <button
                        className="btn btn-secondary btn-lg"
                        onClick={() => void advanceToStep(currentStepIdx + 1)}
                        title="Salta al blocco successivo"
                      >
                        <SkipForward size={18} />
                      </button>
                      <button className="btn btn-danger btn-lg" onClick={stopWorkout}>
                        <Square size={18} /> Stop
                      </button>
                    </>
                  )}
                </div>
              </section>
            )}

            {/* Live Logs */}
            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip cyan">
                    <Zap size={15} />
                  </span>
                  Log Bluetooth &amp; Motore
                  <span className="badge">{logs.length}</span>
                </h2>
                <div className="row" style={{ gap: 6 }}>
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={logs.length === 0}
                    onClick={() => {
                      const text = logs
                        .map((l) => `[${l.timestamp}] [${l.level.toUpperCase()}] ${l.message}`)
                        .join('\n');
                      navigator.clipboard
                        ?.writeText(text)
                        .then(() => addLog('Log copiati negli appunti.', 'info'))
                        .catch(() => addLog('Impossibile copiare automaticamente i log.', 'warn'));
                    }}
                  >
                    Copia log
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setLogs([])}>
                    Pulisci
                  </button>
                </div>
              </div>
              <div className="log-box">
                {logs.length === 0 ? (
                  <span style={{ color: 'var(--muted)' }}>Nessun evento registrato.</span>
                ) : (
                  logs.map((l) => (
                    <div
                      key={l.id}
                      style={{
                        color:
                          l.level === 'error'
                            ? '#fca5a5'
                            : l.level === 'warn'
                              ? '#fde047'
                              : l.level === 'ble'
                                ? '#93c5fd'
                                : '#d1d5db',
                      }}
                    >
                      [{l.timestamp}] {l.message}
                    </div>
                  ))
                )}
              </div>
            </section>
          </>
        )}

        {/* TAB 3: CALIBRATED SIMULATION */}
        {tab === 'simulation' && <SimulationView steps={steps} safety={safety} />}

        {/* TAB 4: COACH AI & SESSION EXPORT */}
        {tab === 'coach' && (
          <CoachStudioView
            sessions={workoutHistory}
            selectedSessionId={selectedSessionId}
            onSelectSession={(id) => setSelectedSessionId(id)}
            onDeleteSession={(id) =>
              setWorkoutHistory((prev) => prev.filter((s) => s.id !== id))
            }
            onGenerateDemoSession={() => {
              const demo = createSessionFromSimulation(steps, safety);
              setWorkoutHistory((prev) => [demo, ...prev].slice(0, 15));
              setSelectedSessionId(demo.id);
            }}
            onSaveAnalysis={(sessionId: string, analysis: CoachAiAnalysis) =>
              setWorkoutHistory((prev) =>
                prev.map((s) => (s.id === sessionId ? { ...s, aiAnalysis: analysis } : s)),
              )
            }
            aiSettings={aiSettings}
            onGoToSettings={() => setTab('settings')}
          />
        )}

        {/* TAB 5: SETTINGS & SAFETY */}
        {tab === 'settings' && (
          <>
            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip">
                    <Sparkles size={16} />
                  </span>
                  Vision AI (Lettura Screenshot)
                </h2>
                {aiSettings.provider === 'gemini' && (
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary btn-sm"
                    style={{ textDecoration: 'none' }}
                  >
                    Crea Key Gratis
                  </a>
                )}
              </div>

              <div className="grid-2">
                <div className="field">
                  <label>Provider AI</label>
                  <select
                    className="select"
                    value={aiSettings.provider}
                    onChange={(e) => {
                      const provider = e.target.value as 'gemini' | 'openai';
                      setGeminiTestStatus(null);
                      setAiSettings((p) => ({
                        ...p,
                        provider,
                        model: provider === 'gemini' ? 'gemini-3.8-flash' : 'gpt-4o-mini',
                      }));
                    }}
                  >
                    <option value="gemini">Google Gemini (Free Tier)</option>
                    <option value="openai">OpenAI</option>
                  </select>
                </div>

                <div className="field">
                  <label>Modello</label>
                  <input
                    className="input"
                    list={aiSettings.provider === 'gemini' ? 'gemini-models' : undefined}
                    value={aiSettings.model}
                    onChange={(e) => setAiSettings((p) => ({ ...p, model: e.target.value }))}
                  />
                  {aiSettings.provider === 'gemini' && (
                    <datalist id="gemini-models">
                      <option value="gemini-3.8-flash" />
                      <option value="gemini-3.5-flash-lite" />
                      <option value="gemini-3-flash-preview" />
                      <option value="gemini-2.5-flash" />
                    </datalist>
                  )}
                </div>
              </div>

              <div className="field" style={{ marginTop: 10 }}>
                <label>API Key (salvata solo localmente nel tuo browser)</label>
                <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                  <input
                    className="input"
                    type="password"
                    placeholder={aiSettings.provider === 'gemini' ? 'AIza...' : 'sk-...'}
                    value={aiSettings.apiKey}
                    onChange={(e) => {
                      setGeminiTestStatus(null);
                      setAiSettings((p) => ({ ...p, apiKey: e.target.value }));
                    }}
                  />
                  {aiSettings.provider === 'gemini' && (
                    <button
                      className="btn btn-secondary btn-sm"
                      style={{ whiteSpace: 'nowrap' }}
                      disabled={geminiTesting || !aiSettings.apiKey.trim()}
                      onClick={async () => {
                        setGeminiTesting(true);
                        try {
                          const res = await testGeminiApiKey(aiSettings.apiKey, aiSettings.model);
                          setGeminiTestStatus({ ok: res.ok, msg: res.message });
                        } catch (err) {
                          setGeminiTestStatus({ ok: false, msg: (err as Error).message });
                        } finally {
                          setGeminiTesting(false);
                        }
                      }}
                    >
                      {geminiTesting ? 'Verifico...' : 'Testa Key'}
                    </button>
                  )}
                </div>
              </div>

              {geminiTestStatus && (
                <div
                  className={`alert ${geminiTestStatus.ok ? 'alert-info' : 'alert-warn'}`}
                  style={{ marginTop: 10 }}
                >
                  {geminiTestStatus.msg}
                </div>
              )}
            </section>

            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip green">
                    <Volume2 size={16} />
                  </span>
                  Voce &amp; Audio (ElevenLabs + Cache)
                </h2>
                <a
                  href="https://elevenlabs.io/app/settings/api-keys"
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-secondary btn-sm"
                  style={{ textDecoration: 'none' }}
                >
                  Key ElevenLabs
                </a>
              </div>

              <div className="grid-2">
                <div className="field">
                  <label>Motore Voce</label>
                  <select
                    className="select"
                    value={ttsSettings.provider}
                    onChange={(e) =>
                      setTtsSettings((p) => ({
                        ...p,
                        provider: e.target.value as TtsSettings['provider'],
                      }))
                    }
                  >
                    <option value="browser">Browser (Web Speech gratis)</option>
                    <option value="elevenlabs">ElevenLabs (voce neurale + cache)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Avvisi Vocali</label>
                  <button
                    className={`btn ${safety.voiceFeedback ? 'btn-success' : 'btn-secondary'}`}
                    onClick={() => setSafety((p) => ({ ...p, voiceFeedback: !p.voiceFeedback }))}
                  >
                    <Volume2 size={16} />
                    {safety.voiceFeedback ? 'ATTIVI (Italiano)' : 'DISATTIVI'}
                  </button>
                </div>
              </div>

              {ttsSettings.provider === 'browser' && (
                <>
                  <div className="row" style={{ marginTop: 12 }}>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={async () => {
                        await speakCue(
                          'Zona 2, 143 153 battiti. Buon allenamento!',
                          true,
                          ttsSettings,
                          addLog,
                        );
                        setTtsStatusMsg('Test voce browser riprodotto.');
                      }}
                    >
                      Testa voce browser
                    </button>
                  </div>
                  <div className="alert alert-info" style={{ marginTop: 10 }}>
                    Su Android Chrome usa la voce neurale italiana nativa di Google: 100% gratis,
                    zero limiti e zero accento inglese.
                  </div>
                </>
              )}

              {ttsSettings.provider === 'elevenlabs' && (
                <>
                  <div className="field" style={{ marginTop: 10 }}>
                    <label>ElevenLabs API Key (solo localStorage)</label>
                    <input
                      className="input"
                      type="password"
                      placeholder="sk_..."
                      value={ttsSettings.elevenLabsApiKey}
                      onChange={(e) =>
                        setTtsSettings((p) => ({ ...p, elevenLabsApiKey: e.target.value }))
                      }
                    />
                  </div>

                  <div className="grid-2" style={{ marginTop: 10 }}>
                    <div className="field">
                      <label>Modello ElevenLabs</label>
                      <select
                        className="select"
                        value={ttsSettings.modelId}
                        onChange={(e) =>
                          setTtsSettings((p) => ({
                            ...p,
                            modelId: e.target.value as TtsSettings['modelId'],
                          }))
                        }
                      >
                        <option value="eleven_flash_v2_5">
                          Flash v2.5 (IT forzato · 0,5 cr/char · ~20k/mese free)
                        </option>
                        <option value="eleven_multilingual_v2">
                          Multilingual v2 (1 cr/char · ~10k/mese)
                        </option>
                      </select>
                    </div>

                    <div className="field">
                      <label>Tetto Mensile Crediti (Free = 10.000)</label>
                      <input
                        className="input"
                        type="number"
                        step="500"
                        min="500"
                        max="10000"
                        value={ttsSettings.monthlyCreditLimit}
                        onChange={(e) =>
                          setTtsSettings((p) => ({
                            ...p,
                            monthlyCreditLimit: Number(e.target.value),
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="field" style={{ marginTop: 10 }}>
                    <label>Voce (Multilingue / Italiana)</label>
                    <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                      <select
                        className="select"
                        value={ttsSettings.voiceId}
                        onChange={(e) => {
                          const found = ttsVoices.find((v) => v.voiceId === e.target.value);
                          setTtsSettings((p) => ({
                            ...p,
                            voiceId: e.target.value,
                            voiceName: found?.name || p.voiceName,
                          }));
                        }}
                      >
                        {ttsVoices.map((v) => (
                          <option key={v.voiceId} value={v.voiceId}>
                            {v.name} {v.labels ? `(${v.labels})` : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        className="btn btn-secondary btn-sm"
                        style={{ whiteSpace: 'nowrap' }}
                        disabled={ttsBusy || !ttsSettings.elevenLabsApiKey.trim()}
                        onClick={async () => {
                          setTtsBusy(true);
                          try {
                            const voices = await fetchUserElevenLabsVoices(
                              ttsSettings.elevenLabsApiKey,
                            );
                            if (voices.length > 0) {
                              setTtsVoices(voices);
                              const customOrIt = voices.filter(
                                (v) => v.labels && /Tua voce|ital/i.test(v.labels),
                              );
                              if (!voices.some((v) => v.voiceId === ttsSettings.voiceId)) {
                                setTtsSettings((p) => ({
                                  ...p,
                                  voiceId: voices[0].voiceId,
                                  voiceName: voices[0].name,
                                }));
                              }
                              setTtsStatusMsg(
                                customOrIt.length > 0
                                  ? `Caricate ${voices.length} voci (${customOrIt.length} tue/italiane in cima alla lista).`
                                  : `Caricate ${voices.length} voci dal tuo account ElevenLabs.`,
                              );
                            } else {
                              setTtsStatusMsg('Nessuna voce trovata nel tuo account.');
                            }
                          } catch (err) {
                            setTtsStatusMsg((err as Error).message);
                          } finally {
                            setTtsBusy(false);
                          }
                        }}
                      >
                        Carica mie voci
                      </button>
                    </div>
                  </div>

                  <div className="field" style={{ marginTop: 8 }}>
                    <label>Voice ID personalizzato (opzionale)</label>
                    <input
                      className="input"
                      type="text"
                      placeholder="Incolla Voice ID opzionale..."
                      value={ttsSettings.voiceId}
                      onChange={(e) => {
                        const voiceId = e.target.value.trim();
                        const found = ttsVoices.find((v) => v.voiceId === voiceId);
                        setTtsSettings((p) => ({
                          ...p,
                          voiceId,
                          voiceName: found?.name || 'Voce personalizzata',
                        }));
                      }}
                    />
                  </div>

                  <div className="alert alert-info" style={{ marginTop: 10 }}>
                    <code>Flash v2.5</code> forza <code>language_code: &quot;it&quot;</code>, ma le
                    voci predefinite di ElevenLabs sono speaker inglesi multilingue (leggero accento
                    inglese). Per italiano 100% madrelingua gratis: crea una voce custom con{' '}
                    <strong>Voice Design</strong> su{' '}
                    <a
                      href="https://elevenlabs.io/app/voice-lab"
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: 'inherit', fontWeight: 700 }}
                    >
                      ElevenLabs Voice Lab
                    </a>{' '}
                    (fino a 3 voci gratis nel tuo account) descrivendola come madrelingua italiana,
                    poi premi <strong>Carica mie voci</strong>.
                  </div>

                  <div style={{ marginTop: 12 }}>
                    <div
                      className="row"
                      style={{
                        justifyContent: 'space-between',
                        fontSize: '0.78rem',
                        color: 'var(--muted)',
                        marginBottom: 6,
                      }}
                    >
                      <span>
                        Budget {ttsUsage.monthKey}:{' '}
                        <strong style={{ color: 'var(--text)' }}>
                          {ttsUsage.creditsUsed} / {ttsSettings.monthlyCreditLimit}
                        </strong>{' '}
                        crediti
                      </span>
                      <span>
                        Cache hit: <strong>{ttsUsage.cacheHits}</strong> · Clip salvati:{' '}
                        <strong>{cachedAudioCount}</strong>
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${Math.min(
                            100,
                            (ttsUsage.creditsUsed / Math.max(1, ttsSettings.monthlyCreditLimit)) * 100,
                          )}%`,
                        }}
                      />
                    </div>
                  </div>

                  <div className="row" style={{ marginTop: 12 }}>
                    <button
                      className={`btn btn-sm ${ttsSettings.cacheEnabled ? 'btn-success' : 'btn-secondary'}`}
                      onClick={() =>
                        setTtsSettings((p) => ({ ...p, cacheEnabled: !p.cacheEnabled }))
                      }
                    >
                      Cache locale: {ttsSettings.cacheEnabled ? 'ATTIVA' : 'OFF'}
                    </button>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={ttsBusy || !ttsSettings.elevenLabsApiKey.trim()}
                      onClick={async () => {
                        unlockAudioForMobile();
                        setTtsBusy(true);
                        try {
                          await speakCue(
                            'Zona 2, 143 153 battiti. Buon allenamento!',
                            true,
                            ttsSettings,
                            addLog,
                          );
                          setTtsStatusMsg('Test voce riprodotto! Controlla la cache aggiornata.');
                          await refreshTtsStats();
                        } catch (err) {
                          setTtsStatusMsg((err as Error).message);
                        } finally {
                          setTtsBusy(false);
                        }
                      }}
                    >
                      Testa voce
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={ttsBusy || !ttsSettings.elevenLabsApiKey.trim() || steps.length === 0}
                      onClick={async () => {
                        setTtsBusy(true);
                        try {
                          const res = await precacheWorkoutAudio(steps, ttsSettings);
                          setTtsStatusMsg(
                            `Pre-caricati ${res.generated} nuovi clip (${res.fromCache} già in cache, ${res.creditsSpent} crediti spesi).`,
                          );
                          await refreshTtsStats();
                        } catch (err) {
                          setTtsStatusMsg((err as Error).message);
                        } finally {
                          setTtsBusy(false);
                        }
                      }}
                    >
                      Pre-carica allenamento (~{workoutTtsEstimate?.estimatedCredits ?? 0} cr)
                    </button>
                    <button
                      className="btn btn-danger btn-sm"
                      disabled={ttsBusy || cachedAudioCount === 0}
                      onClick={async () => {
                        await clearTtsAudioCache();
                        await refreshTtsStats();
                        setTtsStatusMsg('Cache audio svuotata.');
                      }}
                    >
                      Svuota cache
                    </button>
                  </div>
                </>
              )}

              {ttsStatusMsg && (
                <div className="alert alert-info" style={{ marginTop: 10 }}>
                  {ttsStatusMsg}
                </div>
              )}
            </section>

            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip amber">
                    <AlertTriangle size={16} />
                  </span>
                  Sicurezza &amp; Controllo PD Cardio
                </h2>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setSafety(DEFAULT_SAFETY)}
                >
                  <RotateCcw size={13} /> Default calibrati
                </button>
              </div>

              <div className="grid-3">
                <div className="field">
                  <label>Velocità Min (km/h)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.5"
                    value={safety.minSpeedKmh}
                    onChange={(e) =>
                      setSafety((p) => ({ ...p, minSpeedKmh: Number(e.target.value) }))
                    }
                  />
                </div>
                <div className="field">
                  <label>Velocità Max (km/h)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.5"
                    value={safety.maxSpeedKmh}
                    onChange={(e) =>
                      setSafety((p) => ({ ...p, maxSpeedKmh: Number(e.target.value) }))
                    }
                  />
                </div>
                <div className="field">
                  <label>Strategia Ritmo</label>
                  <select
                    className="select"
                    value={safety.paceStrategy}
                    onChange={(e) =>
                      setSafety((p) => ({
                        ...p,
                        paceStrategy: e.target.value as SafetySettings['paceStrategy'],
                      }))
                    }
                  >
                    <option value="center">Centro range</option>
                    <option value="slow">Limite lento</option>
                    <option value="fast">Limite veloce</option>
                  </select>
                </div>
              </div>

              <div className="grid-2" style={{ marginTop: 12 }}>
                <div className="field">
                  <label>Intervallo Check FC (sec)</label>
                  <input
                    className="input"
                    type="number"
                    min="4"
                    max="60"
                    value={safety.hrCheckIntervalSec}
                    onChange={(e) =>
                      setSafety((p) => ({ ...p, hrCheckIntervalSec: Number(e.target.value) }))
                    }
                  />
                </div>
                <div className="field">
                  <label>Step Base Velocità (km/h)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="1.0"
                    value={safety.hrSpeedStepKmh}
                    onChange={(e) =>
                      setSafety((p) => ({ ...p, hrSpeedStepKmh: Number(e.target.value) }))
                    }
                  />
                </div>
                <div className="field">
                  <label>Freno Trend FC (bpm / 10s)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.5"
                    min="1.0"
                    max="8.0"
                    value={safety.hrTrendBrakeBpmPer10s}
                    onChange={(e) =>
                      setSafety((p) => ({ ...p, hrTrendBrakeBpmPer10s: Number(e.target.value) }))
                    }
                  />
                </div>
                <div className="field">
                  <label>Finestra Avvio a Freddo (sec)</label>
                  <input
                    className="input"
                    type="number"
                    step="15"
                    min="0"
                    max="300"
                    value={safety.coldStartWindowSec}
                    onChange={(e) =>
                      setSafety((p) => ({ ...p, coldStartWindowSec: Number(e.target.value) }))
                    }
                  />
                </div>
              </div>

              <div style={{ marginTop: 14 }}>
                <label style={{ fontSize: '0.78rem', color: 'var(--muted)', fontWeight: 600, display: 'block', marginBottom: 6 }}>
                  Velocità Feed-Forward per Zona (km/h)
                </label>
                <div className="grid-5">
                  {(['z1', 'z2', 'z3', 'z4', 'z5'] as ZoneKey[]).map((z) => (
                    <div className="field" key={z}>
                      <label>{z.toUpperCase()}</label>
                      <input
                        className="input"
                        type="number"
                        step="0.1"
                        value={safety.zoneStartSpeeds[z]}
                        onChange={(e) => updateZoneSpeed(z, Number(e.target.value))}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="row" style={{ marginTop: 12 }}>
                <button
                  className={`btn btn-sm ${safety.adaptiveZoneMemory ? 'btn-success' : 'btn-secondary'}`}
                  onClick={() => setSafety((p) => ({ ...p, adaptiveZoneMemory: !p.adaptiveZoneMemory }))}
                >
                  Memoria adattiva zone: {safety.adaptiveZoneMemory ? 'ATTIVA' : 'OFF'}
                </button>
                <button
                  className={`btn btn-sm ${safety.enableInclineAssist ? 'btn-success' : 'btn-secondary'}`}
                  onClick={() => setSafety((p) => ({ ...p, enableInclineAssist: !p.enableInclineAssist }))}
                >
                  <Mountain size={14} /> Assistenza Pendenza: {safety.enableInclineAssist ? 'ATTIVA' : 'OFF'}
                </button>
              </div>

              {safety.enableInclineAssist && (
                <div className="grid-3" style={{ marginTop: 12 }}>
                  <div className="field">
                    <label>Pendenza Base (%)</label>
                    <input
                      className="input"
                      type="number"
                      step="0.5"
                      min="0"
                      max="5"
                      value={safety.baseInclinePct}
                      onChange={(e) =>
                        setSafety((p) => ({ ...p, baseInclinePct: Number(e.target.value) }))
                      }
                    />
                  </div>
                  <div className="field">
                    <label>Pendenza Max (%)</label>
                    <input
                      className="input"
                      type="number"
                      step="0.5"
                      min="0"
                      max="12"
                      value={safety.maxInclinePct}
                      onChange={(e) =>
                        setSafety((p) => ({ ...p, maxInclinePct: Number(e.target.value) }))
                      }
                    />
                  </div>
                  <div className="field">
                    <label>Boost Freddo (%)</label>
                    <input
                      className="input"
                      type="number"
                      step="0.5"
                      min="0"
                      max="5"
                      value={safety.coldStartInclineBoostPct}
                      onChange={(e) =>
                        setSafety((p) => ({
                          ...p,
                          coldStartInclineBoostPct: Number(e.target.value),
                        }))
                      }
                    />
                  </div>
                </div>
              )}
            </section>

            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip cyan">
                    <Home size={16} />
                  </span>
                  Home Assistant (Docker Locale — Camera da letto)
                </h2>
                <button
                  className="btn btn-secondary btn-sm"
                  disabled={haBusy || !haStatus?.reachable}
                  onClick={async () => {
                    setHaBusy(true);
                    setHaMsg(null);
                    try {
                      const list = await fetchHaEntities();
                      setHaEntities(list);
                      const pick = (pred: (e: HaEntityOption) => boolean) =>
                        list.find((e) => /camera da letto|hue color/i.test(e.name) && pred(e))?.entityId ||
                        list.find(pred)?.entityId ||
                        '';
                      setHaSettings((p) => ({
                        ...p,
                        tempEntityId:
                          p.tempEntityId ||
                          pick((e) => e.domain === 'sensor' && e.deviceClass === 'temperature'),
                        humidityEntityId:
                          p.humidityEntityId ||
                          pick((e) => e.domain === 'sensor' && e.deviceClass === 'humidity'),
                        co2EntityId:
                          p.co2EntityId ||
                          pick((e) => e.domain === 'sensor' && e.deviceClass === 'carbon_dioxide'),
                        lightEntityId:
                          p.lightEntityId || pick((e) => e.domain === 'light' && Boolean(e.supportsColor)),
                        climateEntityId:
                          p.climateEntityId || pick((e) => e.domain === 'climate'),
                        mediaEntityId:
                          p.mediaEntityId || pick((e) => e.domain === 'media_player'),
                      }));
                      setHaMsg(`Caricate ${list.length} entità da Home Assistant.`);
                    } catch (err) {
                      setHaMsg((err as Error).message);
                    } finally {
                      setHaBusy(false);
                    }
                  }}
                >
                  {haBusy ? 'Carico...' : 'Carica entità da HA'}
                </button>
              </div>

              <div
                className={`alert ${haStatus?.reachable ? 'alert-info' : 'alert-warn'}`}
                style={{ marginBottom: 12 }}
              >
                {haStatus?.message || 'Verifica connessione al bridge locale /api/ha/...'}
              </div>

              {haStatus?.reachable && (
                <>
                  <div className="grid-2">
                    <div className="field">
                      <label>Sensore Temperatura</label>
                      <select
                        className="select"
                        value={haSettings.tempEntityId}
                        onChange={(e) =>
                          setHaSettings((p) => ({ ...p, tempEntityId: e.target.value }))
                        }
                      >
                        <option value="">-- Nessuno --</option>
                        {haEntities
                          .filter((e) => e.domain === 'sensor' && e.deviceClass === 'temperature')
                          .map((e) => (
                            <option key={e.entityId} value={e.entityId}>
                              {e.name} ({e.state} {e.unit || ''})
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Sensore Umidità</label>
                      <select
                        className="select"
                        value={haSettings.humidityEntityId}
                        onChange={(e) =>
                          setHaSettings((p) => ({ ...p, humidityEntityId: e.target.value }))
                        }
                      >
                        <option value="">-- Nessuno --</option>
                        {haEntities
                          .filter((e) => e.domain === 'sensor' && e.deviceClass === 'humidity')
                          .map((e) => (
                            <option key={e.entityId} value={e.entityId}>
                              {e.name} ({e.state}%)
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Luce RGB Zona Cardio (Hue)</label>
                      <select
                        className="select"
                        value={haSettings.lightEntityId}
                        onChange={(e) =>
                          setHaSettings((p) => ({ ...p, lightEntityId: e.target.value }))
                        }
                      >
                        <option value="">-- Nessuna --</option>
                        {haEntities
                          .filter((e) => e.domain === 'light')
                          .map((e) => (
                            <option key={e.entityId} value={e.entityId}>
                              {e.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Clima / Ventilazione</label>
                      <select
                        className="select"
                        value={haSettings.climateEntityId}
                        onChange={(e) =>
                          setHaSettings((p) => ({ ...p, climateEntityId: e.target.value }))
                        }
                      >
                        <option value="">-- Nessuno --</option>
                        {haEntities
                          .filter((e) => e.domain === 'climate')
                          .map((e) => (
                            <option key={e.entityId} value={e.entityId}>
                              {e.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Speaker Stanza</label>
                      <select
                        className="select"
                        value={haSettings.mediaEntityId}
                        onChange={(e) =>
                          setHaSettings((p) => ({ ...p, mediaEntityId: e.target.value }))
                        }
                      >
                        <option value="">-- Nessuno --</option>
                        {haEntities
                          .filter((e) => e.domain === 'media_player')
                          .map((e) => (
                            <option key={e.entityId} value={e.entityId}>
                              {e.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Luminosità Luce Zona (%)</label>
                      <input
                        className="input"
                        type="number"
                        min="10"
                        max="100"
                        step="5"
                        value={haSettings.lightBrightnessPct}
                        onChange={(e) =>
                          setHaSettings((p) => ({
                            ...p,
                            lightBrightnessPct: Number(e.target.value),
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="row" style={{ marginTop: 12 }}>
                    <button
                      className={`btn btn-sm ${haSettings.lightSyncEnabled ? 'btn-success' : 'btn-secondary'}`}
                      onClick={() =>
                        setHaSettings((p) => ({ ...p, lightSyncEnabled: !p.lightSyncEnabled }))
                      }
                    >
                      <Lightbulb size={14} /> Hue Sync Zona FC:{' '}
                      {haSettings.lightSyncEnabled ? 'ATTIVO' : 'OFF'}
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={!haSettings.lightEntityId}
                      onClick={async () => {
                        await syncHaZoneLight(
                          haSettings.lightEntityId,
                          'in-zone',
                          haSettings.lightBrightnessPct,
                        );
                        setHaMsg('Luce testata in Verde (In Zona).');
                      }}
                    >
                      Testa luce (Verde)
                    </button>
                    <button
                      className={`btn btn-sm ${haSettings.autoCoolEnabled ? 'btn-success' : 'btn-secondary'}`}
                      onClick={() =>
                        setHaSettings((p) => ({ ...p, autoCoolEnabled: !p.autoCoolEnabled }))
                      }
                    >
                      <Snowflake size={14} /> Clima Auto:{' '}
                      {haSettings.autoCoolEnabled ? 'ATTIVO' : 'OFF'}
                    </button>
                  </div>
                </>
              )}

              {haMsg && (
                <div className="alert alert-info" style={{ marginTop: 10 }}>
                  {haMsg}
                </div>
              )}
            </section>

            <section className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <span className="icon-chip rose">
                    <Lock size={16} />
                  </span>
                  Accesso Privato &amp; Sessione
                </h2>
              </div>
              <p style={{ fontSize: '0.84rem', color: 'var(--muted)', marginBottom: 12 }}>
                Sito protetto da password lato server Cloudflare Worker con cookie{' '}
                <code>HttpOnly</code> firmato valido 30 giorni.
              </p>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  window.location.assign('/__auth/logout');
                }}
              >
                <LogOut size={14} /> Blocca / Esci (Logout)
              </button>
              <div style={{ fontSize: '0.76rem', color: 'var(--muted)', marginTop: 8 }}>
                Il logout chiude la sessione attiva sul sito Cloudflare online.
              </div>
            </section>
          </>
        )}
      </main>

      <nav className="bottom-nav">
        <div className="bottom-nav-inner">
          <button
            className={`nav-btn ${tab === 'workout' ? 'active' : ''}`}
            onClick={() => setTab('workout')}
          >
            <ImagePlus size={20} />
            Allenamento
          </button>
          <button
            className={`nav-btn ${tab === 'run' ? 'active' : ''}`}
            onClick={() => setTab('run')}
          >
            <Activity size={20} />
            Corsa Live
          </button>
          <button
            className={`nav-btn ${tab === 'simulation' ? 'active' : ''}`}
            onClick={() => setTab('simulation')}
          >
            <TrendingUp size={20} />
            Simulazione
          </button>
          <button
            className={`nav-btn ${tab === 'coach' ? 'active' : ''}`}
            onClick={() => setTab('coach')}
          >
            <Bot size={20} />
            Coach AI
          </button>
          <button
            className={`nav-btn ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            <Settings size={20} />
            Impostazioni
          </button>
        </div>
      </nav>
    </div>
    </>
  );
}

export default App;
