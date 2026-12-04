import { useEffect, useMemo, useRef } from 'react';
import { Heart } from 'lucide-react';
import type { LiveTelemetryPoint, WorkoutStep } from '../types/workout';
import { clamp, formatDuration } from '../services/hrController';

export type VisualAuraState = 'in-zone' | 'low' | 'high' | 'pace';

interface AmbientHaloCanvasProps {
  visualState: VisualAuraState;
  heartRateBpm: number;
  active: boolean;
}

export function AmbientHaloCanvas({
  visualState,
  heartRateBpm,
  active,
}: AmbientHaloCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const palette =
      visualState === 'in-zone'
        ? { r: 16, g: 225, b: 125, r2: 200, g2: 255, b2: 0 }
        : visualState === 'high'
          ? { r: 255, g: 46, b: 99, r2: 255, g2: 92, b2: 50 }
          : { r: 30, g: 165, b: 255, r2: 0, g2: 229, b2: 255 };

    let rafId = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
    };
    resize();
    window.addEventListener('resize', resize);

    const draw = (nowMs: number) => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const bpm = heartRateBpm > 40 ? heartRateBpm : 74;
      const beatFreq = (bpm / 60) * Math.PI * 2;
      const t = nowMs / 1000;
      const pulse = prefersReduced
        ? 0.5
        : 0.5 + 0.5 * Math.sin(t * (active ? beatFreq : 1.1));
      const intensity = active ? 0.3 + pulse * 0.16 : 0.2 + pulse * 0.06;

      // Primary top-left breathing halo
      const rad1 = Math.max(w, h) * (0.46 + pulse * 0.05);
      const g1 = ctx.createRadialGradient(w * 0.24, h * 0.22, 0, w * 0.24, h * 0.22, rad1);
      g1.addColorStop(0, `rgba(${palette.r}, ${palette.g}, ${palette.b}, ${intensity.toFixed(3)})`);
      g1.addColorStop(0.5, `rgba(${palette.r}, ${palette.g}, ${palette.b}, ${(intensity * 0.35).toFixed(3)})`);
      g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, w, h);

      // Secondary right-side counter halo
      const rad2 = Math.max(w, h) * (0.42 + (1 - pulse) * 0.05);
      const g2 = ctx.createRadialGradient(w * 0.78, h * 0.45, 0, w * 0.78, h * 0.45, rad2);
      g2.addColorStop(0, `rgba(${palette.r2}, ${palette.g2}, ${palette.b2}, ${(intensity * 0.72).toFixed(3)})`);
      g2.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, w, h);

      // Subtle heartbeat ripple ring when live
      if (active && !prefersReduced) {
        const phase = (t * (bpm / 60)) % 1;
        const ringR = Math.min(w, h) * (0.14 + phase * 0.34);
        const ringAlpha = (1 - phase) * 0.14;
        ctx.beginPath();
        ctx.arc(w * 0.5, h * 0.42, ringR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${palette.r}, ${palette.g}, ${palette.b}, ${ringAlpha.toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      if (!prefersReduced) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [active, heartRateBpm, visualState]);

  return <canvas ref={canvasRef} className="ambient-halo-canvas" aria-hidden="true" />;
}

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
  hrTrendBpmPer10s: number;
  hrZoneBadgeClass: 'in-zone' | 'low' | 'high';
  workoutActive: boolean;
  isPaused?: boolean;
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
  hrTrendBpmPer10s,
  hrZoneBadgeClass,
  workoutActive,
  isPaused = false,
}: LiveHrGaugeProps) {
  const cx = 120;
  const cy = 104;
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

  const valueDeg = heartRateBpm > 0 ? hrToDeg(heartRateBpm) : startDeg;

  const marker = polarToCartesian(cx, cy, r, valueDeg);

  const activeColor = !isHrMode
    ? '#00e5ff'
    : hrZoneBadgeClass === 'in-zone'
      ? '#c8ff00'
      : hrZoneBadgeClass === 'low'
        ? '#00e5ff'
        : '#ff2e63';

  const statusText = isPaused
    ? '⏸ IN PAUSA'
    : !isHrMode
      ? 'CARDIO LIVE'
      : heartRateBpm <= 0
        ? 'ATTESA CARDIO'
        : hrZoneBadgeClass === 'in-zone'
          ? 'IN ZONA'
          : hrZoneBadgeClass === 'low'
            ? 'SOTTO ZONA'
            : 'SOPRA ZONA';

  return (
    <div className="hr-gauge-wrap">
      <div className={`gauge-zone-tag ${isPaused ? 'paused' : isHrMode ? hrZoneBadgeClass : 'pace'}`}>
        {!isPaused && <Heart size={12} className={heartRateBpm > 0 ? 'heart-pulse' : ''} />}
        <span>{statusText}</span>
      </div>

      <div className="hr-gauge-ring-box">
        <svg
          viewBox="0 0 240 176"
          className="hr-gauge-svg"
          role="img"
          aria-label="Indicatore frequenza cardiaca e zona"
        >
          <defs>
            <linearGradient id="paceArcGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#00e5ff" />
              <stop offset="100%" stopColor="#c8ff00" />
            </linearGradient>
            <filter id="gaugeGlow" filterUnits="userSpaceOnUse" x="0" y="0" width="240" height="176">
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
          {heartRateBpm > 0 && (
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
          {heartRateBpm > 0 && (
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
          <text x="34" y="164" fill="#64748b" fontSize="10" textAnchor="middle" fontFamily="JetBrains Mono, monospace">
            {hrMinScale}
          </text>
          <text x="206" y="164" fill="#64748b" fontSize="10" textAnchor="middle" fontFamily="JetBrains Mono, monospace">
            {hrMaxScale}
          </text>
        </svg>

        <div className="hr-gauge-center">
          <div className="gauge-big-val">
            {heartRateBpm > 0 ? heartRateBpm : '--'}
            <span className="gauge-unit">bpm</span>
          </div>
        </div>
      </div>

      <div className="gauge-sub-line">
        {workoutActive && heartRateBpm > 0
          ? `Trend ${hrTrendBpmPer10s >= 0 ? '↗ +' : '↘ '}${hrTrendBpmPer10s.toFixed(1)}/10s`
          : isHrMode
            ? `Target ${zoneLow}–${zoneHigh} bpm`
            : heartRateBpm > 0
              ? 'Battiti in tempo reale'
              : 'In attesa fascia cardio'}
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

interface LiveTelemetryChartProps {
  samples: LiveTelemetryPoint[];
  activeStep?: WorkoutStep;
  compact?: boolean;
}

export function LiveTelemetryChart({
  samples,
  activeStep,
  compact = false,
}: LiveTelemetryChartProps) {
  const geom = useMemo(() => {
    const W = 460;
    const H = compact ? 228 : 210;
    const padL = 34;
    const padR = 34;
    const padT = 14;
    const padB = 22;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    if (samples.length < 2) {
      return {
        W,
        H,
        padL,
        padR,
        padT,
        padB,
        plotW,
        plotH,
        ready: false as const,
      };
    }

    const minT = samples[0].timeSec;
    const maxT = Math.max(minT + 10, samples[samples.length - 1].timeSec);

    const validHrs = samples.filter((s) => s.heartRateBpm > 0).map((s) => s.heartRateBpm);
    const hrAll = [
      ...validHrs,
      ...(activeStep?.targetType === 'hr_zone' ? [activeStep.targetMin, activeStep.targetMax] : []),
      75,
      165,
    ];
    const minHr = Math.max(55, Math.floor((Math.min(...hrAll) - 6) / 5) * 5);
    const maxHr = Math.min(205, Math.ceil((Math.max(...hrAll) + 6) / 5) * 5);

    const spds = samples.map((s) => s.speedKmh);
    const minSpd = Math.max(0, Math.floor(Math.min(...spds, 5) - 1));
    const maxSpd = Math.max(minSpd + 4, Math.ceil(Math.max(...spds, 12) + 1));

    const xOf = (t: number) => padL + ((t - minT) / Math.max(1, maxT - minT)) * plotW;
    const yHr = (hr: number) =>
      padT + (1 - (hr - minHr) / Math.max(1, maxHr - minHr)) * plotH;
    const ySpd = (spd: number) =>
      padT + (1 - (spd - minSpd) / Math.max(1, maxSpd - minSpd)) * plotH;

    const maxBins = 420;
    let sampled: LiveTelemetryPoint[];
    if (samples.length <= maxBins) {
      sampled = samples;
    } else {
      const innerCount = samples.length - 2;
      const bucketCount = maxBins - 2;
      sampled = [samples[0]];
      for (let b = 0; b < bucketCount; b += 1) {
        const start = 1 + Math.floor((b * innerCount) / bucketCount);
        const end = 1 + Math.floor(((b + 1) * innerCount) / bucketCount);
        const sliceEnd = Math.max(start + 1, end);
        const bucket = samples.slice(start, sliceEnd);
        const mid = bucket[Math.floor(bucket.length / 2)];
        const posHrs = bucket.filter((s) => s.heartRateBpm > 0);
        const avgHr = posHrs.length
          ? posHrs.reduce((acc, s) => acc + s.heartRateBpm, 0) / posHrs.length
          : 0;
        sampled.push({
          ...mid,
          timeSec: bucket.reduce((acc, s) => acc + s.timeSec, 0) / bucket.length,
          distanceM: bucket.reduce((acc, s) => acc + s.distanceM, 0) / bucket.length,
          heartRateBpm: avgHr,
          speedKmh: bucket.reduce((acc, s) => acc + s.speedKmh, 0) / bucket.length,
          inclinePct: bucket.reduce((acc, s) => acc + s.inclinePct, 0) / bucket.length,
        });
      }
      sampled.push(samples[samples.length - 1]);
    }

    const hrPts = sampled.filter((s) => s.heartRateBpm > 0);
    const hrPath = hrPts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(p.timeSec).toFixed(2)},${yHr(p.heartRateBpm).toFixed(2)}`)
      .join(' ');
    const hrArea =
      hrPts.length >= 2
        ? `${hrPath} L${xOf(hrPts[hrPts.length - 1].timeSec).toFixed(2)},${(H - padB).toFixed(2)} L${xOf(hrPts[0].timeSec).toFixed(2)},${(H - padB).toFixed(2)} Z`
        : '';

    const spdPath = sampled
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${xOf(p.timeSec).toFixed(2)},${ySpd(p.speedKmh).toFixed(2)}`)
      .join(' ');
    const spdArea =
      sampled.length >= 2
        ? `${spdPath} L${xOf(sampled[sampled.length - 1].timeSec).toFixed(2)},${(H - padB).toFixed(2)} L${xOf(sampled[0].timeSec).toFixed(2)},${(H - padB).toFixed(2)} Z`
        : '';

    const lastHrPt = hrPts[hrPts.length - 1];
    const lastSpdPt = sampled[sampled.length - 1];

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      ready: true as const,
      minT,
      maxT,
      minHr,
      maxHr,
      minSpd,
      maxSpd,
      xOf,
      yHr,
      ySpd,
      hrPath,
      hrArea,
      spdPath,
      spdArea,
      lastHrPos: lastHrPt ? { x: xOf(lastHrPt.timeSec), y: yHr(lastHrPt.heartRateBpm), v: lastHrPt.heartRateBpm } : null,
      lastSpdPos: lastSpdPt ? { x: xOf(lastSpdPt.timeSec), y: ySpd(lastSpdPt.speedKmh), v: lastSpdPt.speedKmh } : null,
      hrTicks: [minHr, Math.round((minHr + maxHr) / 2), maxHr],
      spdTicks: [minSpd, Math.round((minSpd + maxSpd) / 2), maxSpd],
      timeTicks: [minT, Math.round((minT + maxT) / 2), maxT],
    };
  }, [activeStep, compact, samples]);

  return (
    <div className="live-chart-panel">
      <div className="live-chart-head">
        <span className="chart-pill red">
          <i /> FC (bpm)
        </span>
        <span className="chart-pill blue">
          <i /> Velocità (km/h)
        </span>
      </div>

      {!geom.ready ? (
        <div className="live-chart-empty">
          Avvia l&apos;allenamento per tracciare in tempo reale battiti (rosso) e velocità (blu).
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${geom.W} ${geom.H}`}
          className="chart-svg"
          role="img"
          aria-label="Grafico sovrapposto battiti cardiaci e velocità"
        >
          <defs>
            <linearGradient id="liveHrFill" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(255, 46, 99, 0.36)" />
              <stop offset="100%" stopColor="rgba(255, 46, 99, 0)" />
            </linearGradient>
            <linearGradient id="liveSpdFill" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="rgba(56, 189, 248, 0.25)" />
              <stop offset="100%" stopColor="rgba(56, 189, 248, 0)" />
            </linearGradient>
            <filter id="neonRedGlow" x="-15%" y="-25%" width="130%" height="150%">
              <feGaussianBlur stdDeviation="2.6" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="neonBlueGlow" x="-15%" y="-25%" width="130%" height="150%">
              <feGaussianBlur stdDeviation="2.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {activeStep?.targetType === 'hr_zone' && (
            <rect
              x={geom.padL}
              y={geom.yHr(Math.max(activeStep.targetMin, activeStep.targetMax))}
              width={geom.plotW}
              height={Math.max(
                4,
                geom.yHr(Math.min(activeStep.targetMin, activeStep.targetMax)) -
                  geom.yHr(Math.max(activeStep.targetMin, activeStep.targetMax)),
              )}
              fill="rgba(16, 225, 125, 0.14)"
              stroke="rgba(16, 225, 125, 0.35)"
              strokeWidth="0.8"
            />
          )}

          {geom.hrTicks.map((hr, idx) => {
            const y = geom.yHr(hr);
            const spd = geom.spdTicks[idx];
            return (
              <g key={`grid-${hr}`}>
                <line
                  x1={geom.padL}
                  y1={y}
                  x2={geom.W - geom.padR}
                  y2={y}
                  stroke="rgba(255,255,255,0.07)"
                  strokeDasharray="3,3"
                />
                <text
                  x={geom.padL - 5}
                  y={y + 3.5}
                  textAnchor="end"
                  fill="#fb7185"
                  fontSize="9.5"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {hr}
                </text>
                {spd !== undefined && (
                  <text
                    x={geom.W - geom.padR + 5}
                    y={y + 3.5}
                    textAnchor="start"
                    fill="#38bdf8"
                    fontSize="9.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {spd}
                  </text>
                )}
              </g>
            );
          })}

          {geom.spdArea && <path d={geom.spdArea} fill="url(#liveSpdFill)" />}
          {geom.spdPath && (
            <path
              d={geom.spdPath}
              fill="none"
              stroke="#38bdf8"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              shapeRendering="geometricPrecision"
              filter="url(#neonBlueGlow)"
            />
          )}

          {geom.hrArea && <path d={geom.hrArea} fill="url(#liveHrFill)" />}
          {geom.hrPath && (
            <path
              d={geom.hrPath}
              fill="none"
              stroke="#ff2e63"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              shapeRendering="geometricPrecision"
              filter="url(#neonRedGlow)"
            />
          )}

          {geom.lastSpdPos && (
            <circle
              cx={geom.lastSpdPos.x}
              cy={geom.lastSpdPos.y}
              r="4"
              fill="#e0f2fe"
              stroke="#38bdf8"
              strokeWidth="2"
              filter="url(#neonBlueGlow)"
            />
          )}
          {geom.lastHrPos && (
            <circle
              cx={geom.lastHrPos.x}
              cy={geom.lastHrPos.y}
              r="4.5"
              fill="#ffe4e6"
              stroke="#ff2e63"
              strokeWidth="2.2"
              filter="url(#neonRedGlow)"
            />
          )}

          {geom.timeTicks.map((t, idx) => (
            <text
              key={`xt-${idx}`}
              x={geom.xOf(t)}
              y={geom.H - 5}
              textAnchor="middle"
              fill="#94a3b8"
              fontSize="9.5"
              fontFamily="JetBrains Mono, monospace"
            >
              {formatDuration(t)}
            </text>
          ))}
        </svg>
      )}
    </div>
  );
}
