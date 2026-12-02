import type {
  AiSettings,
  CoachAiAnalysis,
  LiveTelemetryPoint,
  SafetySettings,
  WorkoutSessionRecord,
  WorkoutStep,
} from '../types/workout';
import {
  formatDuration,
  formatPace,
  runOfflineWorkoutSimulation,
} from './hrController';

const HISTORY_STORAGE_KEY = 'tc_workout_history_v1';
const MAX_SESSIONS = 15;
const MAX_STORED_SAMPLES = 900;

export function loadWorkoutHistory(): WorkoutSessionRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as WorkoutSessionRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveWorkoutHistory(sessions: WorkoutSessionRecord[]): void {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(sessions.slice(0, MAX_SESSIONS)));
  } catch {
    // Ignore storage quota errors
  }
}

function downsampleSamples(samples: LiveTelemetryPoint[]): LiveTelemetryPoint[] {
  if (samples.length <= MAX_STORED_SAMPLES) return samples;
  const stride = Math.ceil(samples.length / MAX_STORED_SAMPLES);
  const out: LiveTelemetryPoint[] = [];
  for (let i = 0; i < samples.length; i += stride) {
    out.push(samples[i]);
  }
  const last = samples[samples.length - 1];
  if (out[out.length - 1] !== last) {
    out.push(last);
  }
  return out;
}

export function buildSessionRecord(params: {
  startedAt: string;
  endedAt?: string;
  deviceName: string;
  source: 'ftms' | 'simulator';
  completed: boolean;
  steps: WorkoutStep[];
  samples: LiveTelemetryPoint[];
  environment?: WorkoutSessionRecord['environment'];
}): WorkoutSessionRecord {
  const { startedAt, endedAt, deviceName, source, completed, steps, environment } = params;
  const samples = downsampleSamples(params.samples);
  const last = samples[samples.length - 1];
  const durationSec = last ? Math.max(1, Math.round(last.timeSec)) : 0;
  const distanceKm = last ? Math.round((last.distanceM / 1000) * 100) / 100 : 0;

  const validHrs = samples.filter((s) => s.heartRateBpm > 0).map((s) => s.heartRateBpm);
  const avgHrBpm = validHrs.length
    ? Math.round(validHrs.reduce((a, b) => a + b, 0) / validHrs.length)
    : 0;
  const maxHrBpm = validHrs.length ? Math.max(...validHrs) : 0;

  const movingSpeeds = samples.filter((s) => s.speedKmh > 0.2).map((s) => s.speedKmh);
  const avgSpeedKmh = movingSpeeds.length
    ? Math.round((movingSpeeds.reduce((a, b) => a + b, 0) / movingSpeeds.length) * 10) / 10
    : 0;
  const maxSpeedKmh = movingSpeeds.length ? Math.max(...movingSpeeds) : 0;
  const maxInclinePct = samples.length
    ? Math.max(...samples.map((s) => s.inclinePct))
    : 0;

  const hrZoneSamples = samples.filter((s) => s.targetType === 'hr_zone' && s.heartRateBpm > 0);
  const inZoneCount = hrZoneSamples.filter(
    (s) => s.heartRateBpm >= Math.min(s.targetMin, s.targetMax) && s.heartRateBpm <= Math.max(s.targetMin, s.targetMax),
  ).length;
  const hrTimeInZonePct = hrZoneSamples.length
    ? Math.round((inZoneCount / hrZoneSamples.length) * 100)
    : 100;

  return {
    id: `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    startedAt,
    endedAt: endedAt ?? new Date().toISOString(),
    deviceName,
    source,
    completed,
    durationSec,
    distanceKm,
    avgHrBpm,
    maxHrBpm,
    avgSpeedKmh,
    maxSpeedKmh,
    maxInclinePct: Math.round(maxInclinePct * 10) / 10,
    hrTimeInZonePct,
    ...(environment ? { environment } : {}),
    steps,
    samples,
  };
}

export function createSessionFromSimulation(
  steps: WorkoutStep[],
  safety: SafetySettings,
): WorkoutSessionRecord {
  const sim = runOfflineWorkoutSimulation(steps, safety, 'smart');
  const now = Date.now();
  const startedAt = new Date(now - sim.summary.totalTimeSec * 1000).toISOString();
  const endedAt = new Date(now).toISOString();
  const samples: LiveTelemetryPoint[] = sim.points.map((p) => {
    const step = steps[p.stepIdx] || steps[0];
    return {
      timeSec: p.timeSec,
      distanceM: Math.round(p.distanceKm * 1000),
      heartRateBpm: Math.round(p.hrBpm),
      speedKmh: Math.round(p.speedKmh * 10) / 10,
      inclinePct: Math.round(p.inclinePct * 10) / 10,
      stepIdx: p.stepIdx,
      stepLabel: p.stepLabel,
      targetType: p.targetType,
      targetMin: p.targetMin,
      targetMax: p.targetMax || step?.targetMax || 0,
    };
  });

  return buildSessionRecord({
    startedAt,
    endedAt,
    deviceName: 'Simulatore Adidas T24c (Demo)',
    source: 'simulator',
    completed: true,
    steps,
    samples,
  });
}

function triggerFileDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFileStamp(iso: string): string {
  return iso.slice(0, 16).replace(/[:T]/g, '-');
}

export function exportSessionJson(session: WorkoutSessionRecord): void {
  const payload = JSON.stringify(session, null, 2);
  triggerFileDownload(
    `treadmill-coach-${safeFileStamp(session.startedAt)}.json`,
    payload,
    'application/json;charset=utf-8',
  );
}

export function exportSessionCsv(session: WorkoutSessionRecord): void {
  const header =
    'time_sec,distance_m,heart_rate_bpm,speed_kmh,pace_sec_km,incline_pct,step_idx,step_label,target_type,target_min,target_max';
  const rows = session.samples.map((s) => {
    const paceSec = s.speedKmh > 0.3 ? Math.round(3600 / s.speedKmh) : 0;
    const escapedLabel = `"${s.stepLabel.replaceAll('"', '""')}"`;
    return [
      s.timeSec,
      Math.round(s.distanceM),
      s.heartRateBpm,
      s.speedKmh.toFixed(1),
      paceSec,
      s.inclinePct.toFixed(1),
      s.stepIdx + 1,
      escapedLabel,
      s.targetType,
      s.targetMin,
      s.targetMax,
    ].join(',');
  });
  triggerFileDownload(
    `treadmill-coach-${safeFileStamp(session.startedAt)}.csv`,
    [header, ...rows].join('\n'),
    'text/csv;charset=utf-8',
  );
}

export function exportSessionTcx(session: WorkoutSessionRecord): void {
  const startMs = Date.parse(session.startedAt) || Date.now();
  const trackpoints = session.samples
    .map((s) => {
      const iso = new Date(startMs + s.timeSec * 1000).toISOString();
      const speedMs = (s.speedKmh / 3.6).toFixed(3);
      const hrXml =
        s.heartRateBpm > 0
          ? `<HeartRateBpm><Value>${Math.round(s.heartRateBpm)}</Value></HeartRateBpm>`
          : '';
      return `        <Trackpoint>
          <Time>${iso}</Time>
          <DistanceMeters>${s.distanceM.toFixed(1)}</DistanceMeters>
          ${hrXml}
          <Extensions><ns3:TPX><ns3:Speed>${speedMs}</ns3:Speed></ns3:TPX></Extensions>
        </Trackpoint>`;
    })
    .join('\n');

  const tcx = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase
  xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"
  xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
  <Activities>
    <Activity Sport="Running">
      <Id>${session.startedAt}</Id>
      <Lap StartTime="${session.startedAt}">
        <TotalTimeSeconds>${session.durationSec}</TotalTimeSeconds>
        <DistanceMeters>${Math.round(session.distanceKm * 1000)}</DistanceMeters>
        <MaximumSpeed>${(session.maxSpeedKmh / 3.6).toFixed(3)}</MaximumSpeed>
        <Calories>0</Calories>
        ${session.avgHrBpm > 0 ? `<AverageHeartRateBpm><Value>${session.avgHrBpm}</Value></AverageHeartRateBpm>` : ''}
        ${session.maxHrBpm > 0 ? `<MaximumHeartRateBpm><Value>${session.maxHrBpm}</Value></MaximumHeartRateBpm>` : ''}
        <Intensity>Active</Intensity>
        <TriggerMethod>Manual</TriggerMethod>
        <Track>
${trackpoints}
        </Track>
      </Lap>
      <Notes>Treadmill Coach FTMS (${session.deviceName})</Notes>
    </Activity>
  </Activities>
</TrainingCenterDatabase>`;

  triggerFileDownload(
    `treadmill-coach-${safeFileStamp(session.startedAt)}.tcx`,
    tcx,
    'application/vnd.garmin.tcx+xml;charset=utf-8',
  );
}

export function buildCoachAiPromptText(session: WorkoutSessionRecord): string {
  const avgPace = session.avgSpeedKmh > 0.3 ? formatPace(3600 / session.avgSpeedKmh) : '--';
  const blockMap = new Map<number, LiveTelemetryPoint[]>();
  for (const pt of session.samples) {
    const arr = blockMap.get(pt.stepIdx) || [];
    arr.push(pt);
    blockMap.set(pt.stepIdx, arr);
  }

  const blockLines = Array.from(blockMap.entries()).map(([idx, pts]) => {
    const first = pts[0];
    const hrs = pts.filter((p) => p.heartRateBpm > 0).map((p) => p.heartRateBpm);
    const spds = pts.map((p) => p.speedKmh);
    const avgHr = hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : 0;
    const minHr = hrs.length ? Math.min(...hrs) : 0;
    const maxHr = hrs.length ? Math.max(...hrs) : 0;
    const avgSpd = spds.length ? spds.reduce((a, b) => a + b, 0) / spds.length : 0;
    const maxInc = pts.length ? Math.max(...pts.map((p) => p.inclinePct)) : 0;
    const inZone =
      first.targetType === 'hr_zone' && hrs.length
        ? Math.round(
            (hrs.filter((h) => h >= first.targetMin && h <= first.targetMax).length / hrs.length) *
              100,
          )
        : null;
    const targetDesc =
      first.targetType === 'hr_zone'
        ? `Target FC ${first.targetMin}-${first.targetMax} bpm`
        : `Target Ritmo ${formatPace(first.targetMin)}-${formatPace(first.targetMax)}/km`;
    return `- Blocco #${idx + 1} "${first.stepLabel}" (${targetDesc}): FC media ${avgHr} bpm (min ${minHr}, max ${maxHr})${inZone !== null ? `, in zona ${inZone}%` : ''}, vel media ${avgSpd.toFixed(1)} km/h (${avgSpd > 0.3 ? formatPace(3600 / avgSpd) : '--'}/km), pendenza max ${maxInc.toFixed(1)}%`;
  });

  const stride = Math.max(1, Math.floor(session.samples.length / 24));
  const checkpoints = session.samples
    .filter((_, idx) => idx % stride === 0 || idx === session.samples.length - 1)
    .map(
      (s) =>
        `${formatDuration(s.timeSec)} | ${(s.distanceM / 1000).toFixed(2)}km | ${s.heartRateBpm}bpm | ${s.speedKmh.toFixed(1)}km/h | ${s.inclinePct.toFixed(1)}%`,
    )
    .join('\n');

  const envParts: string[] = [];
  if (session.environment?.avgTempC !== undefined) {
    envParts.push(`${session.environment.avgTempC.toFixed(1)}°C`);
  }
  if (session.environment?.avgHumidityPct !== undefined) {
    envParts.push(`${Math.round(session.environment.avgHumidityPct)}% umidità`);
  }
  if (session.environment?.avgCo2Ppm !== undefined) {
    envParts.push(`${Math.round(session.environment.avgCo2Ppm)} ppm CO2`);
  }
  const envLine = envParts.length ? `\n- Ambiente stanza: ${envParts.join(' · ')}` : '';

  return `Sei un coach professionista di corsa su tapis roulant. Analizza questa sessione reale registrata su Adidas T24c e dammi un feedback tecnico chiaro e pratico in italiano.

RIEPILOGO SESSIONE:
- Dispositivo: ${session.deviceName} (${session.completed ? 'Completata' : 'Interrotta'})
- Durata: ${formatDuration(session.durationSec)} | Distanza: ${session.distanceKm.toFixed(2)} km
- FC Media / Max: ${session.avgHrBpm} / ${session.maxHrBpm} bpm | Tempo in Zona FC: ${session.hrTimeInZonePct}%
- Velocità Media / Max: ${session.avgSpeedKmh.toFixed(1)} / ${session.maxSpeedKmh.toFixed(1)} km/h (passo medio ${avgPace}/km)
- Pendenza Max usata: ${session.maxInclinePct.toFixed(1)}%${envLine}

DETTAGLIO BLOCCHI:
${blockLines.join('\n')}

CAMPIONI TIMELINE (tempo | distanza | FC | velocità | pendenza):
${checkpoints}`;
}

function parseCoachJson(text: string, provider: 'gemini' | 'openai', model: string): CoachAiAnalysis {
  const cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const raw = JSON.parse(cleaned) as Partial<CoachAiAnalysis>;
  const scoreNum = Number(raw.score);
  return {
    analyzedAt: new Date().toISOString(),
    provider,
    model,
    score: Number.isFinite(scoreNum) ? Math.max(0, Math.min(100, Math.round(scoreNum))) : 78,
    headline: typeof raw.headline === 'string' && raw.headline.trim() ? raw.headline.trim() : 'Analisi completata',
    summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
    hrZoneAnalysis: typeof raw.hrZoneAnalysis === 'string' ? raw.hrZoneAnalysis.trim() : '',
    paceInclineAnalysis:
      typeof raw.paceInclineAnalysis === 'string' ? raw.paceInclineAnalysis.trim() : '',
    tips: Array.isArray(raw.tips)
      ? raw.tips.map((t) => String(t).trim()).filter(Boolean).slice(0, 5)
      : [],
  };
}

export async function analyzeSessionWithCoachAi(
  session: WorkoutSessionRecord,
  aiSettings: AiSettings,
): Promise<CoachAiAnalysis> {
  const key = aiSettings.apiKey.trim();
  if (!key) {
    throw new Error('Inserisci prima la tua API Key (Gemini o OpenAI) nelle Impostazioni.');
  }

  const prompt = `${buildCoachAiPromptText(session)}

Rispondi SOLO con un oggetto JSON valido con questa struttura esatta:
{
  "score": 85,
  "headline": "Titolo sintetico della prestazione (max 8 parole)",
  "summary": "Valutazione generale in 2-3 frasi.",
  "hrZoneAnalysis": "Analisi risposta cardiaca, deriva e precisione nelle zone FC.",
  "paceInclineAnalysis": "Analisi passo, velocità e uso della pendenza.",
  "tips": ["Consiglio pratico 1", "Consiglio pratico 2", "Consiglio pratico 3"]
}`;

  if (aiSettings.provider === 'gemini') {
    const model = aiSettings.model || 'gemini-3.8-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(key)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.35,
        },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Errore Gemini (${res.status}): ${errBody.slice(0, 180)}`);
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Risposta vuota da Gemini Coach AI.');
    return parseCoachJson(text, 'gemini', model);
  }

  const model = aiSettings.model || 'gpt-4o-mini';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.35,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Errore OpenAI (${res.status}): ${errBody.slice(0, 180)}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = json.choices?.[0]?.message?.content;
  if (!text) throw new Error('Risposta vuota da OpenAI Coach AI.');
  return parseCoachJson(text, 'openai', model);
}
