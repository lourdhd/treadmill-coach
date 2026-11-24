import type {
  ElevenLabsVoiceOption,
  TtsSettings,
  TtsUsageStats,
  WorkoutStep,
} from '../types/workout';
import type { LogCallback } from './ftmsBluetooth';
import { speakItalian } from './hrController';

const TTS_CACHE_NAME = 'tc-elevenlabs-audio-v2';
const TTS_USAGE_KEY = 'tc_tts_usage_v1';

export const DEFAULT_ELEVENLABS_VOICES: ElevenLabsVoiceOption[] = [
  { voiceId: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah (Multilingue)', labels: 'Femminile · Chiara' },
  { voiceId: 'Xb7hH8MSUJpSbSDYk0k2', name: 'Alice (Multilingue)', labels: 'Femminile · Calda' },
  { voiceId: 'CwhRBWXzGAHq8TQ4Fs17', name: 'Roger (Multilingue)', labels: 'Maschile · Coach' },
  { voiceId: 'IKne3meq5aSn9XLyUdCD', name: 'Charlie (Multilingue)', labels: 'Maschile · Energica' },
  { voiceId: 'XrExE9yKIg1WjnnlVkGX', name: 'Matilda (Multilingue)', labels: 'Femminile · Naturale' },
];

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  provider: 'browser',
  elevenLabsApiKey: '',
  voiceId: 'EXAVITQu4vr4xnSDxMaL',
  voiceName: 'Sarah (Multilingue)',
  modelId: 'eleven_flash_v2_5',
  monthlyCreditLimit: 8500,
  cacheEnabled: true,
};

const memoryAudioCache = new Map<string, Blob>();
let sharedAudioEl: HTMLAudioElement | null = null;
let activeObjectUrl: string | null = null;

function getCurrentMonthKey(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${m}`;
}

export function normalizeCueText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function hashText(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
}

function buildCacheUrl(text: string, settings: TtsSettings): string {
  const norm = normalizeCueText(text);
  return `https://cache.treadmill-coach.local/tts/it/${encodeURIComponent(settings.modelId)}/${encodeURIComponent(settings.voiceId)}/${hashText(norm)}`;
}

export function estimateCreditsForText(
  text: string,
  modelId: TtsSettings['modelId'],
): number {
  const len = normalizeCueText(text).length;
  if (len === 0) return 0;
  const multiplier = modelId === 'eleven_flash_v2_5' ? 0.5 : 1.0;
  return Math.ceil(len * multiplier);
}

export function getTtsUsage(): TtsUsageStats {
  const currentMonth = getCurrentMonthKey();
  const empty: TtsUsageStats = {
    monthKey: currentMonth,
    charsUsed: 0,
    creditsUsed: 0,
    apiCalls: 0,
    cacheHits: 0,
  };
  try {
    const raw = localStorage.getItem(TTS_USAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<TtsUsageStats>;
    if (parsed.monthKey !== currentMonth) {
      localStorage.setItem(TTS_USAGE_KEY, JSON.stringify(empty));
      return empty;
    }
    return { ...empty, ...parsed };
  } catch {
    return empty;
  }
}

function saveTtsUsage(usage: TtsUsageStats): TtsUsageStats {
  try {
    localStorage.setItem(TTS_USAGE_KEY, JSON.stringify(usage));
  } catch {
    // Ignore storage quota errors
  }
  return usage;
}

export function recordCacheHit(): TtsUsageStats {
  const usage = getTtsUsage();
  usage.cacheHits += 1;
  return saveTtsUsage(usage);
}

export function recordApiSpend(chars: number, credits: number): TtsUsageStats {
  const usage = getTtsUsage();
  usage.charsUsed += chars;
  usage.creditsUsed += credits;
  usage.apiCalls += 1;
  return saveTtsUsage(usage);
}

async function readCachedBlob(cacheUrl: string): Promise<Blob | null> {
  const mem = memoryAudioCache.get(cacheUrl);
  if (mem) return mem;

  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(TTS_CACHE_NAME);
      const match = await cache.match(cacheUrl);
      if (match) {
        return await match.blob();
      }
    } catch {
      // Ignore Cache API errors
    }
  }
  return null;
}

async function writeCachedBlob(cacheUrl: string, blob: Blob): Promise<void> {
  memoryAudioCache.set(cacheUrl, blob);
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(TTS_CACHE_NAME);
      await cache.put(
        cacheUrl,
        new Response(blob, {
          headers: { 'Content-Type': blob.type || 'audio/mpeg' },
        }),
      );
    } catch {
      // Ignore Cache API write errors
    }
  }
}

export async function getCachedAudioCount(): Promise<number> {
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await window.caches.open(TTS_CACHE_NAME);
      const keys = await cache.keys();
      return Math.max(keys.length, memoryAudioCache.size);
    } catch {
      return memoryAudioCache.size;
    }
  }
  return memoryAudioCache.size;
}

export async function clearTtsAudioCache(): Promise<void> {
  memoryAudioCache.clear();
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      await window.caches.delete(TTS_CACHE_NAME);
    } catch {
      // Ignore Cache API delete errors
    }
  }
}

export function unlockAudioForMobile(): void {
  if (typeof window === 'undefined') return;
  try {
    if (!sharedAudioEl) {
      sharedAudioEl = new Audio();
      sharedAudioEl.preload = 'auto';
    }
    // 1-sample silent WAV to unlock HTMLAudioElement playback inside user gesture on Android/iOS
    const silentWav =
      'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
    if (!sharedAudioEl.src) {
      sharedAudioEl.src = silentWav;
    }
    sharedAudioEl.muted = true;
    const p = sharedAudioEl.play();
    if (p) {
      p.then(() => {
        if (sharedAudioEl) {
          sharedAudioEl.pause();
          sharedAudioEl.muted = false;
        }
      }).catch(() => {
        if (sharedAudioEl) sharedAudioEl.muted = false;
      });
    }
  } catch {
    // Ignore unlock errors
  }
}

async function playAudioBlob(blob: Blob): Promise<void> {
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
  }
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
  const url = URL.createObjectURL(blob);
  activeObjectUrl = url;
  sharedAudioEl.muted = false;
  sharedAudioEl.src = url;
  await sharedAudioEl.play();
}

export async function fetchOrGetCachedElevenLabsAudio(
  text: string,
  settings: TtsSettings,
): Promise<{ blob: Blob; fromCache: boolean; creditsSpent: number }> {
  const norm = normalizeCueText(text);
  if (!norm) {
    throw new Error('Testo vocale vuoto');
  }

  const cacheUrl = buildCacheUrl(norm, settings);
  if (settings.cacheEnabled) {
    const cached = await readCachedBlob(cacheUrl);
    if (cached) {
      recordCacheHit();
      return { blob: cached, fromCache: true, creditsSpent: 0 };
    }
  }

  const apiKey = settings.elevenLabsApiKey.trim();
  if (!apiKey) {
    throw new Error('API Key ElevenLabs mancante');
  }

  const usage = getTtsUsage();
  const estCredits = estimateCreditsForText(norm, settings.modelId);
  if (usage.creditsUsed + estCredits > settings.monthlyCreditLimit) {
    throw new Error(
      `Limite mensile ElevenLabs raggiunto (${usage.creditsUsed}/${settings.monthlyCreditLimit} crediti)`,
    );
  }

  const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
    settings.voiceId,
  )}?output_format=mp3_22050_32`;

  const payload: Record<string, unknown> = {
    text: norm,
    model_id: settings.modelId,
    voice_settings: {
      stability: 0.5,
      similarity_boost: 0.75,
    },
  };
  if (settings.modelId === 'eleven_flash_v2_5') {
    payload.language_code = 'it';
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (
      res.status === 402 ||
      /paid_plan_required|voice_library|library voices/i.test(errText)
    ) {
      throw new Error(
        'Piano Free ElevenLabs: questa voce della Voice Library richiede un piano a pagamento. Usa una voce predefinita o creane una italiana gratis con Voice Design su ElevenLabs.',
      );
    }
    throw new Error(`ElevenLabs HTTP ${res.status}: ${errText.slice(0, 140)}`);
  }

  const blob = await res.blob();
  if (settings.cacheEnabled) {
    await writeCachedBlob(cacheUrl, blob);
  }
  recordApiSpend(norm.length, estCredits);
  return { blob, fromCache: false, creditsSpent: estCredits };
}

export async function speakCue(
  text: string,
  enabled: boolean,
  ttsSettings: TtsSettings,
  onLog?: LogCallback,
): Promise<void> {
  if (!enabled) return;
  const norm = normalizeCueText(text);
  if (!norm) return;

  if (ttsSettings.provider === 'elevenlabs' && ttsSettings.elevenLabsApiKey.trim()) {
    try {
      const { blob, fromCache, creditsSpent } = await fetchOrGetCachedElevenLabsAudio(
        norm,
        ttsSettings,
      );
      await playAudioBlob(blob);
      onLog?.(
        fromCache
          ? `Audio ElevenLabs da cache (0 crediti): "${norm}"`
          : `Audio ElevenLabs generato (${creditsSpent} crediti): "${norm}"`,
        'info',
      );
      return;
    } catch (err) {
      onLog?.(
        `Fallback voce browser (${(err as Error).message})`,
        'warn',
      );
    }
  }

  speakItalian(norm, true);
}

function formatPaceSpoken(secPerKm: number): string {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) return '';
  const mins = Math.floor(secPerKm / 60);
  const secs = Math.round(secPerKm % 60);
  if (secs === 60) return `${mins + 1} al chilometro`;
  return secs === 0
    ? `${mins} al chilometro`
    : `${mins} e ${secs.toString().padStart(2, '0')} al chilometro`;
}

/**
 * Generates concise, deterministic Italian phrases so repeated blocks (e.g. Zona 2)
 * reuse the exact same cached ElevenLabs audio clip at 0 credits.
 */
export function buildStepCueText(step: WorkoutStep): string {
  if (step.targetType === 'pace') {
    return `${step.label}, ritmo ${formatPaceSpoken(step.targetMin)}`;
  }
  const zoneLabel = step.zoneName?.trim() || step.label;
  return `${zoneLabel}, ${step.targetMin} ${step.targetMax} battiti`;
}

export function getUniqueWorkoutCues(steps: WorkoutStep[]): string[] {
  const set = new Set<string>();
  if (steps.length > 0) {
    set.add(normalizeCueText(`Allenamento avviato. ${buildStepCueText(steps[0])}`));
  }
  for (const s of steps) {
    set.add(normalizeCueText(buildStepCueText(s)));
  }
  set.add('Allenamento completato! Ottimo lavoro.');
  set.add('Allenamento terminato.');
  return Array.from(set);
}

export async function estimateWorkoutTtsCost(
  steps: WorkoutStep[],
  settings: TtsSettings,
): Promise<{
  totalCues: number;
  alreadyCached: number;
  toGenerate: number;
  estimatedCredits: number;
  cuesToGenerate: string[];
}> {
  const cues = getUniqueWorkoutCues(steps);
  let alreadyCached = 0;
  const cuesToGenerate: string[] = [];
  let estimatedCredits = 0;

  for (const cue of cues) {
    const cacheUrl = buildCacheUrl(cue, settings);
    const cached = settings.cacheEnabled ? await readCachedBlob(cacheUrl) : null;
    if (cached) {
      alreadyCached += 1;
    } else {
      cuesToGenerate.push(cue);
      estimatedCredits += estimateCreditsForText(cue, settings.modelId);
    }
  }

  return {
    totalCues: cues.length,
    alreadyCached,
    toGenerate: cuesToGenerate.length,
    estimatedCredits,
    cuesToGenerate,
  };
}

export async function precacheWorkoutAudio(
  steps: WorkoutStep[],
  settings: TtsSettings,
): Promise<{ generated: number; fromCache: number; creditsSpent: number }> {
  const cues = getUniqueWorkoutCues(steps);
  let generated = 0;
  let fromCache = 0;
  let creditsSpent = 0;

  for (const cue of cues) {
    const res = await fetchOrGetCachedElevenLabsAudio(cue, settings);
    if (res.fromCache) {
      fromCache += 1;
    } else {
      generated += 1;
      creditsSpent += res.creditsSpent;
    }
  }

  return { generated, fromCache, creditsSpent };
}

export async function fetchUserElevenLabsVoices(
  apiKey: string,
): Promise<ElevenLabsVoiceOption[]> {
  const key = apiKey.trim();
  if (!key) {
    throw new Error('Inserisci prima la API Key ElevenLabs.');
  }
  const res = await fetch('https://api.elevenlabs.io/v1/voices', {
    headers: { 'xi-api-key': key },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Errore ElevenLabs (${res.status}): ${errText.slice(0, 140)}`);
  }
  const json = (await res.json()) as {
    voices?: Array<{
      voice_id: string;
      name: string;
      category?: string;
      labels?: Record<string, string>;
    }>;
  };

  const mapped = (json.voices || []).map((v) => {
    const isCustom = v.category === 'generated' || v.category === 'cloned';
    const labelVals = v.labels
      ? [
          v.labels.accent,
          v.labels.language,
          v.labels.gender,
          ...Object.values(v.labels),
        ].filter((val, idx, arr): val is string => Boolean(val) && arr.indexOf(val) === idx)
      : [];
    const isItalian = labelVals.some((val) => /ital|^it$/i.test(val.trim()));
    const parts = [
      ...(isCustom ? ['Tua voce'] : []),
      ...labelVals.slice(0, 2),
    ];
    return {
      voiceId: v.voice_id,
      name: v.name,
      labels: parts.length > 0 ? parts.join(' · ') : undefined,
      priority: (isCustom ? 2 : 0) + (isItalian ? 1 : 0),
    };
  });

  mapped.sort((a, b) => b.priority - a.priority);
  return mapped.map(({ voiceId, name, labels }) => ({ voiceId, name, labels }));
}
