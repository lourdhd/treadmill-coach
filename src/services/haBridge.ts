import type {
  HaEntityOption,
  HaLightSnapshot,
  HaRoomLiveState,
  HaRoomSettings,
} from '../types/workout';
import type { VisualAuraState } from '../components/LiveVisuals';

export const DEFAULT_HA_SETTINGS: HaRoomSettings = {
  enabled: true,
  tempEntityId: '',
  humidityEntityId: '',
  co2EntityId: '',
  lightEntityId: '',
  lightSyncEnabled: true,
  lightBrightnessPct: 60,
  climateEntityId: '',
  autoCoolEnabled: false,
  autoCoolTempC: 21.5,
  autoCoolHrBpm: 148,
  mediaEntityId: '',
};

export interface HaBridgeStatus {
  available: boolean;
  configured: boolean;
  reachable: boolean;
  message: string;
}

export async function checkHaStatus(): Promise<HaBridgeStatus> {
  try {
    const res = await fetch('api/ha/status', { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      return {
        available: false,
        configured: false,
        reachable: false,
        message: 'Bridge locale Home Assistant attivo solo in modalità Docker.',
      };
    }
    const json = (await res.json()) as {
      configured?: boolean;
      reachable?: boolean;
      message?: string;
    };
    return {
      available: true,
      configured: Boolean(json.configured),
      reachable: Boolean(json.reachable),
      message: json.message || '',
    };
  } catch {
    return {
      available: false,
      configured: false,
      reachable: false,
      message: 'Bridge locale Home Assistant non disponibile.',
    };
  }
}

export async function fetchHaEntities(): Promise<HaEntityOption[]> {
  const res = await fetch('api/ha/entities', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Errore lettura entità HA (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { entities?: HaEntityOption[]; error?: string };
  if (json.error) throw new Error(json.error);
  return json.entities || [];
}

export async function fetchHaRoomState(
  settings: HaRoomSettings,
): Promise<HaRoomLiveState | null> {
  const params = new URLSearchParams();
  if (settings.tempEntityId) params.set('temp', settings.tempEntityId);
  if (settings.humidityEntityId) params.set('humidity', settings.humidityEntityId);
  if (settings.co2EntityId) params.set('co2', settings.co2EntityId);
  if (settings.lightEntityId) params.set('light', settings.lightEntityId);
  if (settings.climateEntityId) params.set('climate', settings.climateEntityId);
  if (settings.mediaEntityId) params.set('media', settings.mediaEntityId);

  if (!Array.from(params.keys()).length) return null;

  try {
    const res = await fetch(`api/ha/room?${params.toString()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as HaRoomLiveState;
  } catch {
    return null;
  }
}

export function getRgbForVisualState(state: VisualAuraState): [number, number, number] {
  switch (state) {
    case 'in-zone':
      return [16, 235, 110];
    case 'high':
      return [255, 32, 80];
    case 'low':
    case 'pace':
    default:
      return [30, 175, 255];
  }
}

export async function syncHaZoneLight(
  entityId: string,
  visualState: VisualAuraState,
  brightnessPct: number,
): Promise<void> {
  if (!entityId) return;
  await fetch('api/ha/light-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      entityId,
      rgb: getRgbForVisualState(visualState),
      brightnessPct,
    }),
  });
}

export async function restoreHaLight(
  entityId: string,
  snapshot?: HaLightSnapshot,
): Promise<void> {
  if (!entityId || !snapshot) return;
  await fetch('api/ha/light-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      entityId,
      action: 'restore',
      snapshot,
    }),
  });
}

export async function controlHaClimate(
  entityId: string,
  action: 'on' | 'off',
  mode = 'fan_only',
  targetTempC?: number,
): Promise<void> {
  if (!entityId) return;
  await fetch('api/ha/climate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entityId, action, mode, targetTempC }),
  });
}

export async function controlHaMedia(
  entityId: string,
  action: 'play_pause' | 'next' | 'previous',
): Promise<void> {
  if (!entityId) return;
  await fetch('api/ha/media', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entityId, action }),
  });
}

export interface HaTreadmillTelemetryPayload {
  status: 'idle' | 'running' | 'paused';
  speedKmh: number;
  inclinePct: number;
  heartRateBpm: number;
  paceLabel: string;
  distanceKm: number;
  elapsedS: number;
  stepLabel: string;
}

export async function publishHaTreadmillTelemetry(
  payload: HaTreadmillTelemetryPayload,
): Promise<void> {
  try {
    await fetch('api/ha/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // Ignore transient network errors so workouts are never interrupted
  }
}
