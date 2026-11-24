import { Heart } from 'lucide-react';
import type { WorkoutStep } from '../types/workout';
import { clamp, formatPace } from '../services/hrController';

interface WorkoutProfileBarProps {
  steps: WorkoutStep[];
  totalDistanceKm: number;
}

type StepIntensityTier = {
  heightPct: number;
  className: string;
  tag: string;
};

function classifyStepVisual(step: WorkoutStep): StepIntensityTier {
  const lbl = `${step.label} ${step.zoneName ?? ''}`.toLowerCase();
  if (step.phaseType === 'cooldown' || lbl.includes('defatic')) {
    return { heightPct: 34, className: 'tier-cooldown', tag: 'Defat.' };
  }
  if (step.phaseType === 'warmup' || lbl.includes('riscald')) {
    return { heightPct: 44, className: 'tier-warmup', tag: 'Warmup' };
  }
  if (step.phaseType === 'recovery' || step.phaseType === 'rest' || lbl.includes('rec')) {
    return { heightPct: 40, className: 'tier-z1', tag: 'Rec.' };
  }
  if (step.targetType === 'pace') {
    const avgPace = (step.targetMin + step.targetMax) / 2;
    if (avgPace <= 290) return { heightPct: 92, className: 'tier-z4', tag: 'Ritmo Fast' };
    if (avgPace <= 345) return { heightPct: 74, className: 'tier-pace', tag: 'Ritmo' };
    return { heightPct: 58, className: 'tier-pace', tag: 'Ritmo Easy' };
  }
  const midHr = (step.targetMin + step.targetMax) / 2;
  if (midHr >= 170 || lbl.includes('zona 5') || lbl.includes('z5')) {
    return { heightPct: 100, className: 'tier-z5', tag: 'Z5' };
  }
  if (midHr >= 160 || lbl.includes('zona 4') || lbl.includes('z4')) {
    return { heightPct: 86, className: 'tier-z4', tag: 'Z4' };
  }
  if (midHr >= 153 || lbl.includes('zona 3') || lbl.includes('z3')) {
    return { heightPct: 72, className: 'tier-z3', tag: 'Z3' };
  }
  if (midHr >= 140 || lbl.includes('zona 2') || lbl.includes('z2')) {
    return { heightPct: 58, className: 'tier-z2', tag: 'Z2' };
  }
  return { heightPct: 42, className: 'tier-z1', tag: 'Z1' };
}

function stepWeight(step: WorkoutStep): number {
  if (step.durationType === 'distance') {
    return Math.max(0.15, step.durationValue);
  }
  return Math.max(0.15, step.durationValue / 360);
}

export function WorkoutProfileBar({ steps, totalDistanceKm }: WorkoutProfileBarProps) {
  const hrCount = steps.filter((s) => s.targetType === 'hr_zone').length;
  const paceCount = steps.filter((s) => s.targetType === 'pace').length;
  const totalWeight = Math.max(
    0.1,
    steps.reduce((acc, s) => acc + stepWeight(s), 0),
  );

  return (
    <div className="workout-profile-wrap">
      <div className="profile-kpi-strip">
        <div className="profile-kpi-pill">
          <span>Distanza stimata</span>
          <strong>{totalDistanceKm.toFixed(2)} km</strong>
        </div>
        <div className="profile-kpi-pill">
          <span>Blocchi</span>
          <strong>{steps.length}</strong>
        </div>
        <div className="profile-kpi-pill">
          <span>Zone FC / Ritmo</span>
          <strong>
            {hrCount} FC · {paceCount} Ritmo
          </strong>
        </div>
      </div>

      {steps.length > 0 && (
        <>
          <div className="workout-profile-bar" aria-label="Profilo intensità allenamento">
            {steps.map((step, idx) => {
              const visual = classifyStepVisual(step);
              const widthPct = (stepWeight(step) / totalWeight) * 100;
              return (
                <div
                  key={step.id}
                  className="profile-seg-col"
                  style={{ flexBasis: `${widthPct}%`, flexGrow: widthPct }}
                  title={`#${idx + 1} ${step.label} · ${
                    step.durationType === 'distance'
                      ? `${step.durationValue} km`
                      : `${step.durationValue}s`
                  }`}
                >
                  <div
                    className={`profile-seg-bar ${visual.className}`}
                    style={{ height: `${visual.heightPct}%` }}
                  >
                    {widthPct >= 11 && <span className="profile-seg-tag">{visual.tag}</span>}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="profile-legend">
            <span>
              <i className="legend-dot tier-warmup" /> Warmup / Z1
            </span>
            <span>
              <i className="legend-dot tier-z2" /> Zona 2
            </span>
            <span>
              <i className="legend-dot tier-pace" /> Target Ritmo
            </span>
            <span>
              <i className="legend-dot tier-z3" /> Zona 3
            </span>
            <span>
              <i className="legend-dot tier-z4" /> Z4 / Z5
            </span>
          </div>
        </>
      )}
    </div>
  );
}

interface LiveHrGaugeProps {
  step: WorkoutStep;
  heartRateBpm: number;
  speedKmh: number;
  hrTrendBpmPer10s: number;
  hrZoneBadgeClass: 'in-zone' | 'low' | 'high';
  stepProgressPct: number;
  remainingLabel: string;
  workoutActive: boolean;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
): string {
  const clampedEnd = Math.max(startDeg + 0.6, endDeg);
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, clampedEnd);
  const largeArc = clampedEnd - startDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(
    2,
  )} ${end.y.toFixed(2)}`;
}

export function LiveHrGauge({
  step,
  heartRateBpm,
  speedKmh,
  hrTrendBpmPer10s,
  hrZoneBadgeClass,
  stepProgressPct,
  remainingLabel,
  workoutActive,
}: LiveHrGaugeProps) {
  const cx = 120;
  const cy = 112;
  const r = 84;
  const startDeg = -120;
  const endDeg = 120;

  const isHrMode = step.targetType === 'hr_zone';
  const hrMinScale = 65;
  const hrMaxScale = 190;
  const hrToDeg = (hr: number) => {
    const norm = clamp((hr - hrMinScale) / (hrMaxScale - hrMinScale), 0, 1);
    return startDeg + norm * (endDeg - startDeg);
  };

  const zoneLow = Math.min(step.targetMin, step.targetMax);
  const zoneHigh = Math.max(step.targetMin, step.targetMax);
  const zoneStartDeg = hrToDeg(zoneLow);
  const zoneEndDeg = hrToDeg(zoneHigh);

  const valueDeg = isHrMode
    ? heartRateBpm > 0
      ? hrToDeg(heartRateBpm)
      : startDeg
    : startDeg + (clamp(stepProgressPct, 0, 100) / 100) * (endDeg - startDeg);

  const marker = polarToCartesian(cx, cy, r, valueDeg);

  const activeColor = !isHrMode
    ? '#00e5ff'
    : hrZoneBadgeClass === 'in-zone'
      ? '#c8ff00'
      : hrZoneBadgeClass === 'low'
        ? '#00e5ff'
        : '#ff2e63';

  const statusText = !isHrMode
    ? `RITMO TARGET ${formatPace(step.targetMin)}`
    : heartRateBpm <= 0
      ? 'ATTESA CARDIO'
      : hrZoneBadgeClass === 'in-zone'
        ? 'IN ZONA'
        : hrZoneBadgeClass === 'low'
          ? 'SOTTO ZONA'
          : 'SOPRA ZONA';

  const livePaceSec = speedKmh > 0.5 ? 3600 / speedKmh : 0;

  return (
    <div className="hr-gauge-wrap">
      <svg
        viewBox="0 0 240 198"
        className="hr-gauge-svg"
        role="img"
        aria-label="Indicatore frequenza cardiaca e zona"
      >
        <defs>
          <linearGradient id="paceArcGrad" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#00e5ff" />
            <stop offset="100%" stopColor="#c8ff00" />
          </linearGradient>
          <filter id="gaugeGlow" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Track */}
        <path
          d={describeArc(cx, cy, r, startDeg, endDeg)}
          fill="none"
          stroke="rgba(255, 255, 255, 0.08)"
          strokeWidth="12"
          strokeLinecap="round"
        />

        {/* Target HR Band */}
        {isHrMode && (
          <path
            d={describeArc(cx, cy, r, zoneStartDeg, zoneEndDeg)}
            fill="none"
            stroke="rgba(16, 185, 129, 0.42)"
            strokeWidth="16"
            strokeLinecap="butt"
          />
        )}

        {/* Active Value Arc */}
        {(isHrMode ? heartRateBpm > 0 : stepProgressPct > 0) && (
          <path
            d={describeArc(cx, cy, r, startDeg, valueDeg)}
            fill="none"
            stroke={isHrMode ? activeColor : 'url(#paceArcGrad)'}
            strokeWidth="12"
            strokeLinecap="round"
            filter="url(#gaugeGlow)"
          />
        )}

        {/* Live Marker Dot */}
        {(isHrMode ? heartRateBpm > 0 : stepProgressPct > 0) && (
          <circle
            cx={marker.x}
            cy={marker.y}
            r="6.5"
            fill="#ffffff"
            stroke={activeColor}
            strokeWidth="3.5"
            filter="url(#gaugeGlow)"
          />
        )}

        {/* Scale Endpoints */}
        <text x="34" y="168" fill="#64748b" fontSize="10" textAnchor="middle" fontFamily="JetBrains Mono, monospace">
          {isHrMode ? `${hrMinScale}` : '0%'}
        </text>
        <text x="206" y="168" fill="#64748b" fontSize="10" textAnchor="middle" fontFamily="JetBrains Mono, monospace">
          {isHrMode ? `${hrMaxScale}` : '100%'}
        </text>
      </svg>

      <div className="hr-gauge-center">
        <div className={`gauge-zone-tag ${isHrMode ? hrZoneBadgeClass : 'pace'}`}>
          {isHrMode && <Heart size={12} className={heartRateBpm > 0 ? 'heart-pulse' : ''} />}
          <span>{statusText}</span>
        </div>

        {isHrMode ? (
          <>
            <div className="gauge-big-val">
              {heartRateBpm > 0 ? heartRateBpm : '--'}
              <span className="gauge-unit">bpm</span>
            </div>
            <div className="gauge-sub-line">
              {workoutActive && heartRateBpm > 0
                ? `Trend ${hrTrendBpmPer10s >= 0 ? '↗ +' : '↘ '}${hrTrendBpmPer10s.toFixed(1)}/10s`
                : `Target ${zoneLow}–${zoneHigh} bpm`}
            </div>
          </>
        ) : (
          <>
            <div className="gauge-big-val">
              {livePaceSec > 0 ? formatPace(livePaceSec) : "--'--\""}
              <span className="gauge-unit">/km</span>
            </div>
            <div className="gauge-sub-line">
              FC {heartRateBpm > 0 ? `${heartRateBpm} bpm` : '--'} · Restano {remainingLabel}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function InclineRampGraphic({ inclinePct }: { inclinePct: number }) {
  const clamped = clamp(inclinePct, 0, 12);
  // Subtle visual tilt angle: 0% flat, 12% steep visible slope
  const risePx = (clamped / 12) * 20;
  const yLeft = 34;
  const yRight = yLeft - risePx;

  return (
    <svg
      viewBox="0 0 110 42"
      className="incline-ramp-svg"
      role="img"
      aria-label={`Pendenza ${clamped.toFixed(1)}%`}
    >
      <defs>
        <linearGradient id="rampFill" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="rgba(255, 159, 28, 0.38)" />
          <stop offset="100%" stopColor="rgba(255, 159, 28, 0.02)" />
        </linearGradient>
      </defs>
      <line x1="8" y1="36" x2="102" y2="36" stroke="rgba(255,255,255,0.12)" strokeWidth="1.5" />
      <polygon
        points={`10,${yLeft} 100,${yRight} 100,36 10,36`}
        fill="url(#rampFill)"
      />
      <line
        x1="10"
        y1={yLeft}
        x2="100"
        y2={yRight}
        stroke="#ff9f1c"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <circle cx="100" cy={yRight} r="3" fill="#ff9f1c" />
    </svg>
  );
}

interface WorkoutTimelineStripProps {
  steps: WorkoutStep[];
  currentStepIdx: number;
  currentStepProgressPct: number;
  nextStepLabel?: string;
}

export function WorkoutTimelineStrip({
  steps,
  currentStepIdx,
  currentStepProgressPct,
  nextStepLabel,
}: WorkoutTimelineStripProps) {
  if (steps.length === 0) return null;
  const totalWeight = Math.max(
    0.1,
    steps.reduce((acc, s) => acc + stepWeight(s), 0),
  );

  return (
    <div className="timeline-strip-wrap">
      <div className="timeline-segments" aria-label="Avanzamento blocchi allenamento">
        {steps.map((s, idx) => {
          const widthPct = (stepWeight(s) / totalWeight) * 100;
          const fillPct =
            idx < currentStepIdx
              ? 100
              : idx === currentStepIdx
                ? clamp(currentStepProgressPct, 0, 100)
                : 0;
          return (
            <div
              key={s.id}
              className={`timeline-seg ${idx === currentStepIdx ? 'is-current' : ''} ${
                idx < currentStepIdx ? 'is-done' : ''
              }`}
              style={{ flexBasis: `${widthPct}%`, flexGrow: widthPct }}
              title={`#${idx + 1} ${s.label}`}
            >
              <div className="timeline-seg-fill" style={{ width: `${fillPct}%` }} />
            </div>
          );
        })}
      </div>
      {nextStepLabel && (
        <div className="timeline-next-row">
          <span>Prossimo blocco</span>
          <strong>{nextStepLabel}</strong>
        </div>
      )}
    </div>
  );
}
