export type PhaseType = 'warmup' | 'run' | 'recovery' | 'cooldown' | 'rest';

export type DurationType = 'distance' | 'time';

export type TargetType = 'pace' | 'hr_zone';

export type PaceStrategy = 'center' | 'slow' | 'fast';

export type ZoneKey = 'z1' | 'z2' | 'z3' | 'z4' | 'z5';

export type WorkoutCategory =
  | 'intervals'
  | 'easy_z2'
  | 'progression'
  | 'tempo'
  | 'hills'
  | 'route'
  | 'custom';

export interface RouteElevationPoint {
  distKm: number;
  eleM: number;
}

export type RouteGuideMode = 'pace' | 'gap_pace' | 'hr_zone' | 'incline_only';

export interface SavedWorkout {
  id: string;
  name: string;
  category: WorkoutCategory;
  notes?: string;
  updatedAt: string;
  steps: WorkoutStep[];
  routeProfile?: RouteElevationPoint[];
}

export type ZoneStartSpeeds = Record<ZoneKey, number>;

export interface WorkoutStep {
  id: string;
  phaseType: PhaseType;
  label: string;
  durationType: DurationType;
  /** km if durationType === 'distance', seconds if durationType === 'time' */
  durationValue: number;
  targetType: TargetType;
  /** seconds per km (if pace) or bpm (if hr_zone) */
  targetMin: number;
  /** seconds per km (if pace) or bpm (if hr_zone) */
  targetMax: number;
  zoneName?: string;
  inclinePct?: number;
  inclineOnly?: boolean;
  elevationStartM?: number;
  elevationEndM?: number;
  rawGradePct?: number;
}

export interface SafetySettings {
  minSpeedKmh: number;
  maxSpeedKmh: number;
  defaultHrStartSpeedKmh: number;
  zoneStartSpeeds: ZoneStartSpeeds;
  adaptiveZoneMemory: boolean;
  paceStrategy: PaceStrategy;
  hrCheckIntervalSec: number;
  hrSpeedStepKmh: number;
  coldStartWindowSec: number;
  hrTrendBrakeBpmPer10s: number;
  enableInclineAssist: boolean;
  baseInclinePct: number;
  maxInclinePct: number;
  coldStartInclineBoostPct: number;
  voiceFeedback: boolean;
}

export interface AiSettings {
  provider: 'gemini' | 'openai';
  apiKey: string;
  model: string;
}

export type TtsProvider = 'browser' | 'elevenlabs';

export interface TtsSettings {
  provider: TtsProvider;
  elevenLabsApiKey: string;
  voiceId: string;
  voiceName?: string;
  modelId: 'eleven_flash_v2_5' | 'eleven_multilingual_v2';
  monthlyCreditLimit: number;
  cacheEnabled: boolean;
}

export interface TtsUsageStats {
  monthKey: string;
  charsUsed: number;
  creditsUsed: number;
  apiCalls: number;
  cacheHits: number;
}

export interface ElevenLabsVoiceOption {
  voiceId: string;
  name: string;
  labels?: string;
}

export interface TreadmillTelemetry {
  connected: boolean;
  deviceName: string;
  source: 'ftms' | 'simulator' | 'none';
  speedKmh: number;
  totalDistanceM: number;
  elapsedTimeS: number;
  heartRateBpm: number;
  inclinationPct: number;
  status: 'idle' | 'running' | 'paused' | 'stopped';
}

export interface LogEntry {
  id: string;
  timestamp: string;
  message: string;
  level: 'info' | 'warn' | 'error' | 'ble';
}

export interface HrSample {
  timeSec: number;
  bpm: number;
}

export interface SimulationPoint {
  timeSec: number;
  distanceKm: number;
  stepIdx: number;
  stepLabel: string;
  targetType: TargetType;
  targetMin: number;
  targetMax: number;
  hrBpm: number;
  steadyHrBpm: number;
  speedKmh: number;
  commandedSpeedKmh: number;
  inclinePct: number;
  commandedInclinePct: number;
}

export interface SimulationBlockStats {
  stepIdx: number;
  label: string;
  targetType: TargetType;
  zoneName?: string;
  targetMin: number;
  targetMax: number;
  durationSec: number;
  distanceKm: number;
  timeInZonePct: number;
  timeToEnterZoneSec: number | null;
  maxOvershootBpm: number;
  avgSpeedKmh: number;
  maxInclinePct: number;
}

export interface SimulationSummary {
  mode: 'smart' | 'legacy';
  totalTimeSec: number;
  totalDistKm: number;
  hrTimeInZonePct: number;
  avgTimeToEnterZoneSec: number | null;
  firstHrBlockEntrySec: number | null;
  maxOvershootBpm: number;
  speedChangesCount: number;
  inclineChangesCount: number;
  maxInclineUsedPct: number;
  blockStats: SimulationBlockStats[];
}

export interface WorkoutSimulationResult {
  points: SimulationPoint[];
  summary: SimulationSummary;
}

export interface LiveTelemetryPoint {
  timeSec: number;
  distanceM: number;
  heartRateBpm: number;
  speedKmh: number;
  inclinePct: number;
  stepIdx: number;
  stepLabel: string;
  targetType: TargetType;
  targetMin: number;
  targetMax: number;
}

export interface CoachAiAnalysis {
  analyzedAt: string;
  provider: 'gemini' | 'openai';
  model: string;
  score: number;
  headline: string;
  summary: string;
  hrZoneAnalysis: string;
  paceInclineAnalysis: string;
  tips: string[];
}

export interface WorkoutSessionRecord {
  id: string;
  startedAt: string;
  endedAt: string;
  deviceName: string;
  source: 'ftms' | 'simulator';
  completed: boolean;
  durationSec: number;
  distanceKm: number;
  avgHrBpm: number;
  maxHrBpm: number;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  maxInclinePct: number;
  hrTimeInZonePct: number;
  environment?: {
    avgTempC?: number;
    avgHumidityPct?: number;
    avgCo2Ppm?: number;
  };
  steps: WorkoutStep[];
  samples: LiveTelemetryPoint[];
  aiAnalysis?: CoachAiAnalysis;
}

export interface HaRoomSettings {
  enabled: boolean;
  tempEntityId: string;
  humidityEntityId: string;
  co2EntityId: string;
  lightEntityId: string;
  lightSyncEnabled: boolean;
  lightBrightnessPct: number;
  climateEntityId: string;
  autoCoolEnabled: boolean;
  autoCoolTempC: number;
  autoCoolHrBpm: number;
  mediaEntityId: string;
}

export interface HaEntityOption {
  entityId: string;
  name: string;
  domain: 'sensor' | 'light' | 'climate' | 'media_player';
  state: string;
  unit?: string;
  deviceClass?: string;
  supportsColor?: boolean;
}

export interface HaLightSnapshot {
  state: 'on' | 'off';
  brightness?: number;
  rgb_color?: [number, number, number];
}

export interface HaRoomLiveState {
  tempC?: number;
  humidityPct?: number;
  co2Ppm?: number;
  lightState?: string;
  lightSnapshot?: HaLightSnapshot;
  climateState?: string;
  climateTempC?: number;
  mediaState?: string;
  mediaTitle?: string;
  mediaArtist?: string;
}
