import type {
  HrSample,
  PaceStrategy,
  SafetySettings,
  SimulationBlockStats,
  SimulationPoint,
  WorkoutSimulationResult,
  WorkoutStep,
  ZoneKey,
  ZoneStartSpeeds,
} from '../types/workout';

export const DEFAULT_ZONE_START_SPEEDS: ZoneStartSpeeds = {
  z1: 8.5,
  z2: 10.1,
  z3: 11.1,
  z4: 12.2,
  z5: 13.5,
};

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function roundToOneDecimal(val: number): number {
  return Math.round(val * 10) / 10;
}

export function roundToHalf(val: number): number {
  return Math.round(val * 2) / 2;
}

/** Convert pace in seconds/km to speed in km/h */
export function paceSecToKmh(secPerKm: number): number {
  if (secPerKm <= 0) return 0;
  return 3600 / secPerKm;
}

/** Format seconds/km as 5'14" */
export function formatPace(secPerKm: number): string {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) return '--\'--"';
  const mins = Math.floor(secPerKm / 60);
  const secs = Math.round(secPerKm % 60);
  if (secs === 60) {
    return `${mins + 1}'00"`;
  }
  return `${mins}'${secs.toString().padStart(2, '0')}"`;
}

/** Format seconds as mm:ss */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Given a pace step (where targetMin is the faster/lower sec/km and targetMax is the slower/higher sec/km,
 * or vice versa), compute the target treadmill speed in km/h clamped to safety limits.
 */
export function computeTargetSpeedForPaceStep(
  step: WorkoutStep,
  strategy: PaceStrategy,
  safety: SafetySettings,
): number {
  const fasterPaceSec = Math.min(step.targetMin, step.targetMax);
  const slowerPaceSec = Math.max(step.targetMin, step.targetMax);

  let chosenPaceSec: number;
  if (strategy === 'fast') {
    chosenPaceSec = fasterPaceSec;
  } else if (strategy === 'slow') {
    chosenPaceSec = slowerPaceSec;
  } else {
    chosenPaceSec = (fasterPaceSec + slowerPaceSec) / 2;
  }

  const rawKmh = paceSecToKmh(chosenPaceSec);
  return roundToOneDecimal(clamp(rawKmh, safety.minSpeedKmh, safety.maxSpeedKmh));
}

export function inferZoneKey(step: WorkoutStep): ZoneKey | null {
  const text = `${step.zoneName || ''} ${step.label || ''}`.toLowerCase();
  const match = text.match(/(?:zona|zone|z)\s*([1-5])\b/);
  if (match) {
    return `z${match[1]}` as ZoneKey;
  }

  if (step.targetType === 'hr_zone') {
    const mid = (step.targetMin + step.targetMax) / 2;
    if (mid < 138) return 'z1';
    if (mid < 154) return 'z2';
    if (mid < 163) return 'z3';
    if (mid < 174) return 'z4';
    return 'z5';
  }

  return null;
}

export function getFeedForwardSpeedForHrStep(
  step: WorkoutStep,
  safety: SafetySettings,
  learnedZoneSpeeds?: Partial<Record<ZoneKey, number>>,
): number {
  const zoneKey = inferZoneKey(step);
  let speed = safety.defaultHrStartSpeedKmh;

  if (zoneKey) {
    const learned = learnedZoneSpeeds?.[zoneKey];
    const configured = safety.zoneStartSpeeds?.[zoneKey];
    if (safety.adaptiveZoneMemory && typeof learned === 'number' && learned > 0) {
      speed = learned;
    } else if (safety.adaptiveZoneMemory && learnedZoneSpeeds && typeof configured === 'number' && configured > 0) {
      const offsets: number[] = [];
      for (const [k, val] of Object.entries(learnedZoneSpeeds) as Array<[ZoneKey, number | undefined]>) {
        const base = safety.zoneStartSpeeds?.[k];
        if (typeof val === 'number' && val > 0 && typeof base === 'number' && base > 0) {
          offsets.push(val - base);
        }
      }
      if (offsets.length > 0) {
        const avgOffset = clamp(
          offsets.reduce((sum, o) => sum + o, 0) / offsets.length,
          -2.0,
          1.5,
        );
        speed = configured + avgOffset;
      } else {
        speed = configured;
      }
    } else if (typeof configured === 'number' && configured > 0) {
      speed = configured;
    }
  }

  return roundToOneDecimal(clamp(speed, safety.minSpeedKmh, safety.maxSpeedKmh));
}

function computeMedian(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeSmoothedHrAndTrend(samples: HrSample[]): {
  smoothedBpm: number;
  trendBpmPer10s: number;
  rejectedGlitches: number;
} {
  const validRaw = samples.filter((s) => s.bpm > 0);
  if (!validRaw.length) {
    return { smoothedBpm: 0, trendBpmPer10s: 0, rejectedGlitches: 0 };
  }

  // Sequential jump-rejection anti-spike filter (ignores 1-5s electrostatic strap glitches)
  const cleanSamples: HrSample[] = [validRaw[0]];
  let consecutiveOutliers = 0;
  let rejectedGlitches = 0;

  for (let i = 1; i < validRaw.length; i += 1) {
    const s = validRaw[i];
    const prevClean = cleanSamples[cleanSamples.length - 1];
    const dt = Math.max(1, s.timeSec - prevClean.timeSec);
    const maxAllowedJump = Math.max(12, dt * 3.5);

    if (Math.abs(s.bpm - prevClean.bpm) > maxAllowedJump) {
      consecutiveOutliers += 1;
      if (consecutiveOutliers < 6) {
        rejectedGlitches += 1;
        continue;
      }
      // 6+ consecutive readings at the new level -> re-lock onto real physiological shift
      consecutiveOutliers = 0;
      cleanSamples.push(s);
    } else {
      consecutiveOutliers = 0;
      cleanSamples.push(s);
    }
  }

  const latest = cleanSamples[cleanSamples.length - 1];
  const now = latest.timeSec;

  const smoothWindow = cleanSamples.filter((s) => s.timeSec >= now - 6);
  const smoothedBpm = smoothWindow.length
    ? computeMedian(smoothWindow.map((s) => s.bpm))
    : latest.bpm;

  const recent = cleanSamples.filter((s) => s.timeSec >= now - 4);
  const earlier = cleanSamples.filter(
    (s) => s.timeSec >= now - 14 && s.timeSec <= now - 8,
  );

  if (recent.length > 0 && earlier.length > 0) {
    const recentAvg = recent.reduce((sum, s) => sum + s.bpm, 0) / recent.length;
    const earlierAvg = earlier.reduce((sum, s) => sum + s.bpm, 0) / earlier.length;
    const recentTime = recent.reduce((sum, s) => sum + s.timeSec, 0) / recent.length;
    const earlierTime = earlier.reduce((sum, s) => sum + s.timeSec, 0) / earlier.length;
    const dt = Math.max(2, recentTime - earlierTime);
    return {
      smoothedBpm: Math.round(smoothedBpm * 10) / 10,
      trendBpmPer10s: Math.round(((recentAvg - earlierAvg) / dt) * 10 * 10) / 10,
      rejectedGlitches,
    };
  }

  if (cleanSamples.length >= 4) {
    const span = cleanSamples[cleanSamples.length - 1].timeSec - cleanSamples[0].timeSec;
    if (span >= 4) {
      const mid = Math.floor(cleanSamples.length / 2);
      const firstHalf = cleanSamples.slice(0, mid);
      const secondHalf = cleanSamples.slice(mid);
      const avg1 = firstHalf.reduce((sum, s) => sum + s.bpm, 0) / firstHalf.length;
      const avg2 = secondHalf.reduce((sum, s) => sum + s.bpm, 0) / secondHalf.length;
      const t1 = firstHalf.reduce((sum, s) => sum + s.timeSec, 0) / firstHalf.length;
      const t2 = secondHalf.reduce((sum, s) => sum + s.timeSec, 0) / secondHalf.length;
      const dt = Math.max(2, t2 - t1);
      return {
        smoothedBpm: Math.round(smoothedBpm * 10) / 10,
        trendBpmPer10s: Math.round(((avg2 - avg1) / dt) * 10 * 10) / 10,
        rejectedGlitches,
      };
    }
  }

  return {
    smoothedBpm: Math.round(smoothedBpm * 10) / 10,
    trendBpmPer10s: 0,
    rejectedGlitches,
  };
}

export interface HrAdjustmentResult {
  nextSpeedKmh: number;
  action: 'hold' | 'speed_up' | 'slow_down';
  reason: string;
}

/**
 * Legacy fixed-step HR zone controller (kept for comparison and fallback).
 */
export function computeNextHrSpeedAdjustment(
  currentSpeedKmh: number,
  currentBpm: number,
  minBpm: number,
  maxBpm: number,
  safety: SafetySettings,
): HrAdjustmentResult {
  if (currentBpm <= 0) {
    return {
      nextSpeedKmh: currentSpeedKmh,
      action: 'hold',
      reason: 'In attesa segnale cardio (0 bpm)',
    };
  }

  const low = Math.min(minBpm, maxBpm);
  const high = Math.max(minBpm, maxBpm);

  if (currentBpm < low) {
    const diff = low - currentBpm;
    const step = diff > 10 ? safety.hrSpeedStepKmh * 1.5 : safety.hrSpeedStepKmh;
    const next = roundToOneDecimal(
      clamp(currentSpeedKmh + step, safety.minSpeedKmh, safety.maxSpeedKmh),
    );
    if (next === currentSpeedKmh) {
      return {
        nextSpeedKmh: currentSpeedKmh,
        action: 'hold',
        reason: `FC bassa (${currentBpm} bpm), già al limite max (${safety.maxSpeedKmh} km/h)`,
      };
    }
    return {
      nextSpeedKmh: next,
      action: 'speed_up',
      reason: `FC ${currentBpm} < ${low} bpm → +${roundToOneDecimal(next - currentSpeedKmh)} km/h`,
    };
  }

  if (currentBpm > high) {
    const diff = currentBpm - high;
    const step = diff > 8 ? safety.hrSpeedStepKmh * 2 : safety.hrSpeedStepKmh;
    const next = roundToOneDecimal(
      clamp(currentSpeedKmh - step, safety.minSpeedKmh, safety.maxSpeedKmh),
    );
    if (next === currentSpeedKmh) {
      return {
        nextSpeedKmh: currentSpeedKmh,
        action: 'hold',
        reason: `FC alta (${currentBpm} bpm), già al limite min (${safety.minSpeedKmh} km/h)`,
      };
    }
    return {
      nextSpeedKmh: next,
      action: 'slow_down',
      reason: `FC ${currentBpm} > ${high} bpm → -${roundToOneDecimal(currentSpeedKmh - next)} km/h`,
    };
  }

  return {
    nextSpeedKmh: currentSpeedKmh,
    action: 'hold',
    reason: `FC ${currentBpm} bpm in zona (${low}–${high})`,
  };
}

export interface HrControlParams {
  currentSpeedKmh: number;
  currentInclinePct: number;
  stepBaseInclinePct: number;
  zoneFeedForwardSpeedKmh: number;
  smoothedBpm: number;
  trendBpmPer10s: number;
  minBpm: number;
  maxBpm: number;
  elapsedWorkoutSec: number;
  secSinceResume?: number;
  safety: SafetySettings;
}

export interface HrControlResult {
  nextSpeedKmh: number;
  nextInclinePct: number;
  action: 'hold' | 'speed_up' | 'slow_down' | 'incline_up' | 'incline_down';
  speedChanged: boolean;
  inclineChanged: boolean;
  reason: string;
  smoothedBpm: number;
  trendBpmPer10s: number;
  isColdStart: boolean;
  inZoneStable: boolean;
}

function proportionalSpeedDelta(diffBpm: number, baseStep: number): number {
  let mult = 1;
  if (diffBpm >= 15) mult = 3;
  else if (diffBpm >= 8) mult = 2.5;
  else if (diffBpm >= 4) mult = 1.5;
  return roundToOneDecimal(Math.min(0.6, Math.max(0.1, baseStep * mult)));
}

/**
 * PD + Feed-Forward + Cold-Start/Post-Pause Protection + Incline Assist HR Zone Controller.
 */
export function computeNextHrControlAdjustment(params: HrControlParams): HrControlResult {
  const {
    currentSpeedKmh,
    currentInclinePct,
    stepBaseInclinePct,
    zoneFeedForwardSpeedKmh,
    smoothedBpm,
    trendBpmPer10s,
    minBpm,
    maxBpm,
    elapsedWorkoutSec,
    secSinceResume,
    safety,
  } = params;

  const isColdStart = elapsedWorkoutSec <= safety.coldStartWindowSec;
  const isPostPause = secSinceResume !== undefined && secSinceResume <= 45;
  const minIncline = clamp(stepBaseInclinePct, safety.baseInclinePct, safety.maxInclinePct);

  if (smoothedBpm <= 0) {
    return {
      nextSpeedKmh: currentSpeedKmh,
      nextInclinePct: currentInclinePct,
      action: 'hold',
      speedChanged: false,
      inclineChanged: false,
      reason: 'In attesa segnale cardio (0 bpm)',
      smoothedBpm,
      trendBpmPer10s,
      isColdStart,
      inZoneStable: false,
    };
  }

  const low = Math.min(minBpm, maxBpm);
  const high = Math.max(minBpm, maxBpm);
  const roundedBpm = Math.round(smoothedBpm);

  let nextSpeed = roundToOneDecimal(clamp(currentSpeedKmh, safety.minSpeedKmh, safety.maxSpeedKmh));
  let nextIncline = roundToHalf(clamp(currentInclinePct, safety.baseInclinePct, safety.maxInclinePct));

  // Case 1: Below HR target zone (with 0.5 bpm sub-beat boundary deadband)
  if (smoothedBpm < low - 0.5) {
    const deficit = low - smoothedBpm;
    const brakeThreshold = safety.hrTrendBrakeBpmPer10s;

    // Derivative trend brake: if HR is already climbing fast, let cardiac lag catch up
    if (trendBpmPer10s >= brakeThreshold && deficit < 12) {
      return {
        nextSpeedKmh: nextSpeed,
        nextInclinePct: nextIncline,
        action: 'hold',
        speedChanged: false,
        inclineChanged: false,
        reason: `FC ${roundedBpm} bpm in salita (+${trendBpmPer10s.toFixed(1)}/10s) → mantengo per evitare overshoot`,
        smoothedBpm,
        trendBpmPer10s,
        isColdStart,
        inZoneStable: false,
      };
    }

    const delta = isPostPause
      ? Math.min(0.2, safety.hrSpeedStepKmh)
      : proportionalSpeedDelta(deficit, safety.hrSpeedStepKmh);
    const speedCap = isPostPause
      ? Math.min(safety.maxSpeedKmh, roundToOneDecimal(zoneFeedForwardSpeedKmh + 0.4))
      : isColdStart
        ? Math.min(safety.maxSpeedKmh, roundToOneDecimal(zoneFeedForwardSpeedKmh + 0.6))
        : safety.maxSpeedKmh;

    const candidateSpeed = roundToOneDecimal(clamp(nextSpeed + delta, safety.minSpeedKmh, speedCap));
    if (candidateSpeed > nextSpeed) {
      nextSpeed = candidateSpeed;
    }

    // Incline assist when below zone during cold start, post-pause, or larger deficit (>= 6 bpm)
    if (safety.enableInclineAssist && (isColdStart || isPostPause || deficit >= 6)) {
      const inclineCap = isPostPause
        ? Math.min(safety.maxInclinePct, roundToHalf(minIncline + 1.0))
        : safety.maxInclinePct;
      const incStep = isPostPause ? 0.5 : deficit >= 12 ? 1.0 : 0.5;
      const candidateIncline = roundToHalf(clamp(nextIncline + incStep, minIncline, inclineCap));
      if (candidateIncline > nextIncline) {
        nextIncline = candidateIncline;
      }
    }

    const speedChanged = nextSpeed !== currentSpeedKmh;
    const inclineChanged = nextIncline !== currentInclinePct;
    const parts: string[] = [];
    if (speedChanged) parts.push(`+${roundToOneDecimal(nextSpeed - currentSpeedKmh).toFixed(1)} km/h`);
    if (inclineChanged) parts.push(`pendenza ${nextIncline.toFixed(1)}%`);

    return {
      nextSpeedKmh: nextSpeed,
      nextInclinePct: nextIncline,
      action: speedChanged ? 'speed_up' : inclineChanged ? 'incline_up' : 'hold',
      speedChanged,
      inclineChanged,
      reason:
        parts.length > 0
          ? `FC ${roundedBpm} < ${low} bpm → ${parts.join(' · ')}`
          : isPostPause
            ? `Ripresa post-pausa (${roundedBpm} bpm): tetto sicurezza ${speedCap.toFixed(1)} km/h`
            : isColdStart
              ? `Avvio a freddo (${roundedBpm} bpm): tetto velocità ${speedCap.toFixed(1)} km/h`
              : `FC bassa (${roundedBpm} bpm), già ai limiti max`,
      smoothedBpm,
      trendBpmPer10s,
      isColdStart,
      inZoneStable: false,
    };
  }

  // Case 2: Above HR target zone (with 0.5 bpm sub-beat boundary deadband)
  if (smoothedBpm > high + 0.5) {
    const excess = smoothedBpm - high;
    const brakeThreshold = safety.hrTrendBrakeBpmPer10s;

    if (trendBpmPer10s <= -brakeThreshold && excess <= 5) {
      return {
        nextSpeedKmh: nextSpeed,
        nextInclinePct: nextIncline,
        action: 'hold',
        speedChanged: false,
        inclineChanged: false,
        reason: `FC ${roundedBpm} bpm già in discesa (${trendBpmPer10s.toFixed(1)}/10s) → mantengo`,
        smoothedBpm,
        trendBpmPer10s,
        isColdStart,
        inZoneStable: false,
      };
    }

    // Drop incline FIRST before cutting speed aggressively
    if (safety.enableInclineAssist && nextIncline > minIncline) {
      nextIncline = roundToHalf(Math.max(minIncline, nextIncline - 1.0));
      if (excess >= 5) {
        const delta = proportionalSpeedDelta(excess - 3, safety.hrSpeedStepKmh);
        nextSpeed = roundToOneDecimal(clamp(nextSpeed - delta, safety.minSpeedKmh, safety.maxSpeedKmh));
      }
    } else {
      const delta = proportionalSpeedDelta(excess, safety.hrSpeedStepKmh);
      nextSpeed = roundToOneDecimal(clamp(nextSpeed - delta, safety.minSpeedKmh, safety.maxSpeedKmh));
    }

    const speedChanged = nextSpeed !== currentSpeedKmh;
    const inclineChanged = nextIncline !== currentInclinePct;
    const parts: string[] = [];
    if (inclineChanged) parts.push(`pendenza ${nextIncline.toFixed(1)}%`);
    if (speedChanged) parts.push(`-${roundToOneDecimal(currentSpeedKmh - nextSpeed).toFixed(1)} km/h`);

    return {
      nextSpeedKmh: nextSpeed,
      nextInclinePct: nextIncline,
      action: speedChanged ? 'slow_down' : inclineChanged ? 'incline_down' : 'hold',
      speedChanged,
      inclineChanged,
      reason:
        parts.length > 0
          ? `FC ${roundedBpm} > ${high} bpm → ${parts.join(' · ')}`
          : `FC alta (${roundedBpm} bpm), già al limite min`,
      smoothedBpm,
      trendBpmPer10s,
      isColdStart,
      inZoneStable: false,
    };
  }

  // Case 3: Inside HR target zone [low, high]
  // Gently taper temporary incline assist back toward base incline once safely inside zone
  const taperThreshold = low + (high - low) * 0.35;
  if (safety.enableInclineAssist && nextIncline > minIncline && smoothedBpm >= taperThreshold) {
    nextIncline = roundToHalf(Math.max(minIncline, nextIncline - 0.5));
    return {
      nextSpeedKmh: nextSpeed,
      nextInclinePct: nextIncline,
      action: 'incline_down',
      speedChanged: false,
      inclineChanged: true,
      reason: `FC ${roundedBpm} bpm in zona → rientro pendenza a ${nextIncline.toFixed(1)}%`,
      smoothedBpm,
      trendBpmPer10s,
      isColdStart,
      inZoneStable: false,
    };
  }

  return {
    nextSpeedKmh: nextSpeed,
    nextInclinePct: nextIncline,
    action: 'hold',
    speedChanged: false,
    inclineChanged: false,
    reason: `FC ${roundedBpm} bpm in zona (${low}–${high})`,
    smoothedBpm,
    trendBpmPer10s,
    isColdStart,
    inZoneStable: true,
  };
}

/**
 * Calibrated physiological model from user's HR curve:
 * - Cold start resting/standing HR ~ 72 bpm
 * - Steady-state: 67 + speedKmh * 8.0 + inclinePct * 3.8
 *   (e.g. 6'25"/km = 9.35 km/h -> 141.8 bpm; 10.1 km/h -> 147.8 bpm Z2; 11.1 km/h -> 155.8 bpm Z3)
 */
export function computeCalibratedSteadyHr(
  speedKmh: number,
  inclinePct: number,
  elapsedRunningSec: number,
): number {
  const drift = Math.min(4.0, elapsedRunningSec * 0.0018);
  return 67 + speedKmh * 8.0 + inclinePct * 3.8 + drift;
}

export function runOfflineWorkoutSimulation(
  steps: WorkoutStep[],
  safety: SafetySettings,
  mode: 'smart' | 'legacy',
): WorkoutSimulationResult {
  if (!steps.length) {
    return {
      points: [],
      summary: {
        mode,
        totalTimeSec: 0,
        totalDistKm: 0,
        hrTimeInZonePct: 0,
        avgTimeToEnterZoneSec: null,
        firstHrBlockEntrySec: null,
        maxOvershootBpm: 0,
        speedChangesCount: 0,
        inclineChangesCount: 0,
        maxInclineUsedPct: 0,
        blockStats: [],
      },
    };
  }

  const points: SimulationPoint[] = [];
  const blockStats: SimulationBlockStats[] = [];

  // Two-component physiological HR kinetics calibrated to user's curve
  let fastHr = 72;
  let slowHr = 72;
  const alphaFast = 1 - Math.exp(-1 / 32);
  const alphaSlow = 1 - Math.exp(-1 / 150);

  let actualSpeedKmh = 0;
  let commandedSpeedKmh = 0;
  let actualInclinePct = safety.baseInclinePct;
  let commandedInclinePct = safety.baseInclinePct;

  let totalTimeSec = 0;
  let totalDistM = 0;
  let speedChangesCount = 0;
  let inclineChangesCount = 0;
  let maxInclineUsedPct = safety.baseInclinePct;

  const learnedZoneSpeeds: Partial<Record<ZoneKey, number>> = {};
  const hrSamples: HrSample[] = [];

  const checkIntervalSec = mode === 'legacy' ? 15 : Math.max(4, Math.round(safety.hrCheckIntervalSec));
  const maxSimSeconds = 7200; // 2h safety cap

  const initStep = (step: WorkoutStep, isFirstStep: boolean, currentHrBpm: number) => {
    const stepBaseIncline = roundToHalf(
      clamp(step.inclinePct ?? safety.baseInclinePct, safety.baseInclinePct, safety.maxInclinePct),
    );

    if (step.targetType === 'pace') {
      const targetSpeed = computeTargetSpeedForPaceStep(step, safety.paceStrategy, safety);
      if (targetSpeed !== commandedSpeedKmh) speedChangesCount += 1;
      commandedSpeedKmh = targetSpeed;

      const targetIncline = mode === 'smart' ? stepBaseIncline : 0;
      if (targetIncline !== commandedInclinePct) inclineChangesCount += 1;
      commandedInclinePct = targetIncline;
      if (isFirstStep) {
        actualSpeedKmh = targetSpeed;
        actualInclinePct = targetIncline;
      }
      return { stepBaseIncline, feedForwardSpeed: targetSpeed };
    }

    if (mode === 'legacy') {
      const legacyEntrySpeed =
        commandedSpeedKmh >= safety.minSpeedKmh ? commandedSpeedKmh : 9.0;
      if (legacyEntrySpeed !== commandedSpeedKmh) speedChangesCount += 1;
      commandedSpeedKmh = roundToOneDecimal(
        clamp(legacyEntrySpeed, safety.minSpeedKmh, safety.maxSpeedKmh),
      );
      if (isFirstStep) {
        actualSpeedKmh = commandedSpeedKmh;
        actualInclinePct = 0;
      }
      commandedInclinePct = 0;
      return { stepBaseIncline: 0, feedForwardSpeed: commandedSpeedKmh };
    }

    // Smart mode entry: feed-forward speed + optional incline boost on cold start / deficit
    const ffSpeed = getFeedForwardSpeedForHrStep(step, safety, learnedZoneSpeeds);
    if (ffSpeed !== commandedSpeedKmh) speedChangesCount += 1;
    commandedSpeedKmh = ffSpeed;

    const isColdStart = totalTimeSec <= safety.coldStartWindowSec;
    const lowBpm = Math.min(step.targetMin, step.targetMax);
    let targetIncline = stepBaseIncline;
    if (safety.enableInclineAssist && (isColdStart || currentHrBpm < lowBpm - 6)) {
      targetIncline = roundToHalf(
        clamp(
          stepBaseIncline + safety.coldStartInclineBoostPct,
          safety.baseInclinePct,
          safety.maxInclinePct,
        ),
      );
    }
    if (targetIncline !== commandedInclinePct) inclineChangesCount += 1;
    commandedInclinePct = targetIncline;
    maxInclineUsedPct = Math.max(maxInclineUsedPct, commandedInclinePct);

    if (isFirstStep) {
      actualSpeedKmh = commandedSpeedKmh;
      actualInclinePct = commandedInclinePct;
    }

    return { stepBaseIncline, feedForwardSpeed: ffSpeed };
  };

  for (let stepIdx = 0; stepIdx < steps.length; stepIdx += 1) {
    const step = steps[stepIdx];
    const currentHrEstimate = 0.74 * fastHr + 0.26 * slowHr;
    const { stepBaseIncline, feedForwardSpeed } = initStep(step, stepIdx === 0, currentHrEstimate);

    const stepStartTime = totalTimeSec;
    const stepStartDistM = totalDistM;
    let countdown = checkIntervalSec;

    let stepInZoneSecs = 0;
    let timeToEnterZoneSec: number | null = null;
    let stepMaxOvershoot = 0;
    let stepSpeedSum = 0;
    let stepMaxIncline = actualInclinePct;
    let stableTicksForMemory = 0;

    while (totalTimeSec < maxSimSeconds) {
      const doneKm = (totalDistM - stepStartDistM) / 1000;
      const doneSec = totalTimeSec - stepStartTime;
      if (step.durationType === 'distance' ? doneKm >= step.durationValue : doneSec >= step.durationValue) {
        break;
      }

      // Advance 1 second of physics
      totalTimeSec += 1;
      actualSpeedKmh += (commandedSpeedKmh - actualSpeedKmh) * 0.55;
      const incDiff = clamp(commandedInclinePct - actualInclinePct, -0.4, 0.4);
      actualInclinePct += incDiff;

      totalDistM += (actualSpeedKmh * 1000) / 3600;

      const steadyHr = computeCalibratedSteadyHr(actualSpeedKmh, actualInclinePct, totalTimeSec);
      fastHr += (steadyHr - fastHr) * alphaFast;
      slowHr += (steadyHr - slowHr) * alphaSlow;

      const ripple = 0.45 * Math.sin(totalTimeSec * 0.17) + 0.25 * Math.cos(totalTimeSec * 0.43);
      const hrBpm = Math.round(clamp(0.74 * fastHr + 0.26 * slowHr + ripple, 65, 200));

      hrSamples.push({ timeSec: totalTimeSec, bpm: hrBpm });
      if (hrSamples.length > 30) hrSamples.shift();

      stepSpeedSum += actualSpeedKmh;
      stepMaxIncline = Math.max(stepMaxIncline, actualInclinePct);
      maxInclineUsedPct = Math.max(maxInclineUsedPct, actualInclinePct);

      if (step.targetType === 'hr_zone') {
        const low = Math.min(step.targetMin, step.targetMax);
        const high = Math.max(step.targetMin, step.targetMax);
        if (hrBpm >= low && hrBpm <= high) {
          stepInZoneSecs += 1;
          if (timeToEnterZoneSec === null) {
            timeToEnterZoneSec = totalTimeSec - stepStartTime;
          }
        }
        if (hrBpm > high) {
          stepMaxOvershoot = Math.max(stepMaxOvershoot, hrBpm - high);
        }
      }

      points.push({
        timeSec: totalTimeSec,
        distanceKm: Math.round((totalDistM / 1000) * 1000) / 1000,
        stepIdx,
        stepLabel: step.label,
        targetType: step.targetType,
        targetMin: step.targetMin,
        targetMax: step.targetMax,
        hrBpm,
        steadyHrBpm: Math.round(steadyHr),
        speedKmh: roundToOneDecimal(actualSpeedKmh),
        commandedSpeedKmh,
        inclinePct: Math.round(actualInclinePct * 10) / 10,
        commandedInclinePct,
      });

      // Controller tick for HR zones
      if (step.targetType === 'hr_zone') {
        countdown -= 1;
        if (countdown <= 0) {
          countdown = checkIntervalSec;
          if (mode === 'legacy') {
            const legacySafety: SafetySettings = {
              ...safety,
              hrCheckIntervalSec: 15,
              hrSpeedStepKmh: 0.2,
            };
            const res = computeNextHrSpeedAdjustment(
              commandedSpeedKmh,
              hrBpm,
              step.targetMin,
              step.targetMax,
              legacySafety,
            );
            if (res.nextSpeedKmh !== commandedSpeedKmh) {
              commandedSpeedKmh = res.nextSpeedKmh;
              speedChangesCount += 1;
            }
          } else {
            const { smoothedBpm, trendBpmPer10s } = computeSmoothedHrAndTrend(hrSamples);
            const res = computeNextHrControlAdjustment({
              currentSpeedKmh: commandedSpeedKmh,
              currentInclinePct: commandedInclinePct,
              stepBaseInclinePct: stepBaseIncline,
              zoneFeedForwardSpeedKmh: feedForwardSpeed,
              smoothedBpm,
              trendBpmPer10s,
              minBpm: step.targetMin,
              maxBpm: step.targetMax,
              elapsedWorkoutSec: totalTimeSec,
              safety,
            });
            if (res.speedChanged) {
              commandedSpeedKmh = res.nextSpeedKmh;
              speedChangesCount += 1;
            }
            if (res.inclineChanged) {
              commandedInclinePct = res.nextInclinePct;
              inclineChangesCount += 1;
            }
            if (res.inZoneStable && actualInclinePct <= stepBaseIncline + 0.1) {
              stableTicksForMemory += 1;
              const zKey = inferZoneKey(step);
              if (safety.adaptiveZoneMemory && zKey && stableTicksForMemory >= 2) {
                learnedZoneSpeeds[zKey] = commandedSpeedKmh;
              }
            } else {
              stableTicksForMemory = 0;
            }
          }
        }
      }
    }

    const durationSec = Math.max(1, totalTimeSec - stepStartTime);
    const distanceKm = Math.round(((totalDistM - stepStartDistM) / 1000) * 100) / 100;

    blockStats.push({
      stepIdx,
      label: step.label,
      targetType: step.targetType,
      zoneName: step.zoneName,
      targetMin: step.targetMin,
      targetMax: step.targetMax,
      durationSec,
      distanceKm,
      timeInZonePct:
        step.targetType === 'hr_zone' ? Math.round((stepInZoneSecs / durationSec) * 100) : 100,
      timeToEnterZoneSec,
      maxOvershootBpm: stepMaxOvershoot,
      avgSpeedKmh: Math.round((stepSpeedSum / durationSec) * 10) / 10,
      maxInclinePct: Math.round(stepMaxIncline * 10) / 10,
    });
  }

  const hrBlocks = blockStats.filter((b) => b.targetType === 'hr_zone');
  const totalHrDuration = hrBlocks.reduce((s, b) => s + b.durationSec, 0);
  const totalHrInZoneSec = hrBlocks.reduce(
    (s, b) => s + (b.timeInZonePct / 100) * b.durationSec,
    0,
  );
  const enteredBlocks = hrBlocks.filter((b) => b.timeToEnterZoneSec !== null);
  const avgTimeToEnterZoneSec = enteredBlocks.length
    ? Math.round(
        enteredBlocks.reduce((s, b) => s + (b.timeToEnterZoneSec ?? 0), 0) / enteredBlocks.length,
      )
    : null;

  return {
    points,
    summary: {
      mode,
      totalTimeSec,
      totalDistKm: Math.round((totalDistM / 1000) * 100) / 100,
      hrTimeInZonePct: totalHrDuration > 0 ? Math.round((totalHrInZoneSec / totalHrDuration) * 100) : 100,
      avgTimeToEnterZoneSec,
      firstHrBlockEntrySec: hrBlocks.length ? hrBlocks[0].timeToEnterZoneSec : null,
      maxOvershootBpm: hrBlocks.reduce((m, b) => Math.max(m, b.maxOvershootBpm), 0),
      speedChangesCount,
      inclineChangesCount,
      maxInclineUsedPct: Math.round(maxInclineUsedPct * 10) / 10,
      blockStats,
    },
  };
}

export function playTransitionBeep(frequency = 880, durationMs = 180): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000);
  } catch {
    // Ignore audio errors if blocked by browser autoplay policy
  }
}

export function speakItalian(text: string, enabled: boolean): void {
  if (!enabled) return;
  try {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'it-IT';
      utterance.rate = 1.05;
      const voices = window.speechSynthesis.getVoices();
      const italianVoices = voices.filter((v) => v.lang?.toLowerCase().startsWith('it'));
      const bestItVoice =
        italianVoices.find((v) => /google|natural|neural|online/i.test(v.name)) ||
        italianVoices[0];
      if (bestItVoice) {
        utterance.voice = bestItVoice;
      }
      window.speechSynthesis.speak(utterance);
    }
  } catch {
    // Ignore speech synthesis errors
  }
}
