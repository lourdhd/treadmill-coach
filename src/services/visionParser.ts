import type { AiSettings, WorkoutStep } from '../types/workout';

/**
 * Exact workout extracted from the user's attached screenshot
 * (Screenshot_2026-11-24-07-46-14-23_efaee9233a816a5de5fd5a4cb49356f4.jpg)
 */
export const SAMPLE_WORKOUT_FROM_SCREENSHOT: WorkoutStep[] = [
  {
    id: 'sample-1',
    phaseType: 'run',
    label: 'Corsa (Ritmo)',
    durationType: 'distance',
    durationValue: 0.5,
    targetType: 'pace',
    targetMin: 347, // 5'47"/km
    targetMax: 388, // 6'28"/km
  },
  {
    id: 'sample-2',
    phaseType: 'run',
    label: 'Corsa (Zona 2)',
    durationType: 'distance',
    durationValue: 0.5,
    targetType: 'hr_zone',
    targetMin: 143,
    targetMax: 153,
    zoneName: 'Zona 2',
  },
  {
    id: 'sample-3',
    phaseType: 'run',
    label: 'Corsa (Ritmo veloce)',
    durationType: 'distance',
    durationValue: 0.5,
    targetType: 'pace',
    targetMin: 314, // 5'14"/km
    targetMax: 347, // 5'47"/km
  },
  {
    id: 'sample-4',
    phaseType: 'run',
    label: 'Corsa (Zona 3)',
    durationType: 'distance',
    durationValue: 0.5,
    targetType: 'hr_zone',
    targetMin: 154,
    targetMax: 158,
    zoneName: 'Zona 3',
  },
  {
    id: 'sample-5',
    phaseType: 'run',
    label: 'Corsa (Zona 2)',
    durationType: 'distance',
    durationValue: 0.5,
    targetType: 'hr_zone',
    targetMin: 143,
    targetMax: 153,
    zoneName: 'Zona 2',
  },
];

const VISION_PROMPT = `Sei un parser esperto di schermate di allenamenti di corsa (app come Zepp, Amazfit, Garmin, Strava, Mi Fitness, Huawei Health).
Analizza gli screenshot forniti in ordine cronologico (dall'alto verso il basso) ed estrai TUTTI i blocchi dell'allenamento in un array JSON valido.

REGOLE DI ESTRAZIONE:
1. Se vengono forniti più screenshot con blocchi parziali o sovrapposti ai bordi, unisci l'elenco ed elimina i duplicati consecutivi identici.
2. Per ogni blocco restituisci un oggetto con esattamente questi campi:
   - "phaseType": "warmup" | "run" | "recovery" | "cooldown" | "rest"
     (es. "Riscaldamento" -> "warmup", "Corsa" -> "run", "Recupero" -> "recovery", "Defaticamento" -> "cooldown", "Riposo" -> "rest")
   - "label": stringa descrittiva breve in italiano (es. "Corsa", "Riscaldamento", "Recupero")
   - "durationType": "distance" | "time"
   - "durationValue": numero. Se "distance" espresso in km (es. "0,50 km" -> 0.5, "500 m" -> 0.5). Se "time" espresso in secondi (es. "10:00" -> 600).
   - "targetType": "pace" | "hr_zone"
   - "targetMin": numero. Se "pace": secondi per km del valore più veloce/basso (es. 5'14" -> 314). Se "hr_zone": bpm minimi (es. 143).
   - "targetMax": numero. Se "pace": secondi per km del valore più lento/alto (es. 5'47" -> 347). Se "hr_zone": bpm massimi (es. 153).
   - "zoneName": stringa opzionale (es. "Zona 2", "Zona 3") se presente.

Rispondi SOLO con un oggetto JSON nel formato:
{ "steps": [ ... ] }
Nessun testo aggiuntivo, nessun markdown fence.`;

async function fileToBase64(file: File): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const commaIdx = result.indexOf(',');
      const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      resolve({ base64, mimeType: file.type || 'image/jpeg' });
    };
    reader.onerror = () => reject(new Error(`Impossibile leggere ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function normalizeSteps(rawSteps: unknown[]): WorkoutStep[] {
  return rawSteps.map((item, idx) => {
    const s = item as Record<string, unknown>;
    const phaseType = (['warmup', 'run', 'recovery', 'cooldown', 'rest'].includes(String(s.phaseType))
      ? s.phaseType
      : 'run') as WorkoutStep['phaseType'];
    const durationType = s.durationType === 'time' ? 'time' : 'distance';
    const targetType = s.targetType === 'hr_zone' ? 'hr_zone' : 'pace';

    return {
      id: `ai-${Date.now()}-${idx}`,
      phaseType,
      label: typeof s.label === 'string' && s.label.trim() ? s.label.trim() : 'Corsa',
      durationType,
      durationValue: Number(s.durationValue) || (durationType === 'distance' ? 0.5 : 300),
      targetType,
      targetMin: Number(s.targetMin) || (targetType === 'pace' ? 330 : 140),
      targetMax: Number(s.targetMax) || (targetType === 'pace' ? 360 : 155),
      zoneName: typeof s.zoneName === 'string' ? s.zoneName : undefined,
    };
  });
}

function extractJsonFromText(text: string): { steps: unknown[] } {
  const cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const parsed = JSON.parse(cleaned) as { steps?: unknown[] };
  if (!parsed || !Array.isArray(parsed.steps)) {
    throw new Error('La risposta AI non contiene un array "steps" valido.');
  }
  return { steps: parsed.steps };
}

export async function parseWorkoutScreenshots(
  files: File[],
  aiSettings: AiSettings,
): Promise<WorkoutStep[]> {
  if (!files.length) {
    throw new Error('Seleziona almeno uno screenshot.');
  }
  if (!aiSettings.apiKey.trim()) {
    throw new Error(
      'Inserisci una API Key (Gemini o OpenAI) nelle Impostazioni, oppure usa "Carica esempio".',
    );
  }

  const encodedImages = await Promise.all(files.map(fileToBase64));

  if (aiSettings.provider === 'gemini') {
    const model = aiSettings.model || 'gemini-3.8-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(aiSettings.apiKey.trim())}`;

    const parts = [
      { text: VISION_PROMPT },
      ...encodedImages.map((img) => ({
        inline_data: {
          mime_type: img.mimeType,
          data: img.base64,
        },
      })),
    ];

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Errore Gemini API (${res.status}): ${errBody.slice(0, 200)}`);
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Risposta vuota da Gemini API.');
    return normalizeSteps(extractJsonFromText(text).steps);
  }

  // OpenAI provider
  const model = aiSettings.model || 'gpt-4o-mini';
  const content = [
    { type: 'text', text: VISION_PROMPT },
    ...encodedImages.map((img) => ({
      type: 'image_url',
      image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
    })),
  ];

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${aiSettings.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content }],
    }),
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Errore OpenAI API (${res.status}): ${errBody.slice(0, 200)}`);
  }

  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = json.choices?.[0]?.message?.content;
  if (!text) throw new Error('Risposta vuota da OpenAI API.');
  return normalizeSteps(extractJsonFromText(text).steps);
}

export async function testGeminiApiKey(
  apiKey: string,
  selectedModel: string,
): Promise<{ ok: boolean; message: string; availableModels?: string[] }> {
  const key = apiKey.trim();
  if (!key) {
    return { ok: false, message: 'Inserisci prima una Gemini API Key.' };
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      ok: false,
      message:
        res.status === 400 || res.status === 403
          ? `Chiave non valida o bloccata (HTTP ${res.status}). Verifica su Google AI Studio.`
          : `Errore HTTP ${res.status}: ${errText.slice(0, 140)}`,
    };
  }

  const data = (await res.json()) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };

  const flashModels = (data.models || [])
    .filter(
      (m) =>
        m.name &&
        m.name.includes('flash') &&
        (m.supportedGenerationMethods || []).includes('generateContent'),
    )
    .map((m) => m.name!.replace(/^models\//, ''));

  const modelOk =
    flashModels.length === 0 || flashModels.includes(selectedModel.trim());

  return {
    ok: true,
    availableModels: flashModels.slice(0, 6),
    message: modelOk
      ? `API Key Gemini valida! (${flashModels.length} modelli Flash disponibili)`
      : `Chiave valida, ma "${selectedModel}" non compare tra i modelli Flash: prova ${flashModels[0] || 'gemini-3.8-flash'}.`,
  };
}
