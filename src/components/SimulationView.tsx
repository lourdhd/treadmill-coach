import { useMemo, useState } from 'react';
import { Activity, Flame, Gauge, Mountain, TrendingUp } from 'lucide-react';
import type { SafetySettings, WorkoutStep } from '../types/workout';
import {
  formatDuration,
  runOfflineWorkoutSimulation,
} from '../services/hrController';

interface SimulationViewProps {
  steps: WorkoutStep[];
  safety: SafetySettings;
}

type ScenarioKey = 'current' | 'cold_z2';

const COLD_START_Z2_SCENARIO: WorkoutStep[] = [
  {
    id: 'cold-z2-1',
    phaseType: 'run',
    label: 'Avvio a freddo (Zona 2)',
    durationType: 'distance',
    durationValue: 0.5,
    targetType: 'hr_zone',
    targetMin: 143,
    targetMax: 153,
    zoneName: 'Zona 2',
  },
  {
    id: 'cold-z2-2',
    phaseType: 'run',
    label: 'Corsa (Ritmo veloce)',
    durationType: 'distance',
    durationValue: 0.5,
    targetType: 'pace',
    targetMin: 314,
    targetMax: 347,
  },
  {
    id: 'cold-z2-3',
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
    id: 'cold-z2-4',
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

export function SimulationView({ steps, safety }: SimulationViewProps) {
  const [scenario, setScenario] = useState<ScenarioKey>('current');
  const [showLegacy, setShowLegacy] = useState(true);

  const activeSteps = useMemo(
    () => (scenario === 'current' ? steps : COLD_START_Z2_SCENARIO),
    [scenario, steps],
  );

  const smartSim = useMemo(
    () => runOfflineWorkoutSimulation(activeSteps, safety, 'smart'),
    [activeSteps, safety],
  );

  const legacySim = useMemo(
    () => runOfflineWorkoutSimulation(activeSteps, safety, 'legacy'),
    [activeSteps, safety],
  );

  const chartGeometry = useMemo(() => {
    const W = 660;
    const H1 = 220;
    const H2 = 155;
    const padL = 38;
    const padR = 38;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH1 = H1 - padT - padB;
    const plotH2 = H2 - padT - padB;

    const maxTime = Math.max(
      1,
      smartSim.summary.totalTimeSec,
      showLegacy ? legacySim.summary.totalTimeSec : 0,
    );

    const allHrs = [
      ...smartSim.points.map((p) => p.hrBpm),
      ...(showLegacy ? legacySim.points.map((p) => p.hrBpm) : []),
      ...activeSteps.filter((s) => s.targetType === 'hr_zone').flatMap((s) => [s.targetMin, s.targetMax]),
      70,
      165,
    ];
    const minHr = Math.max(60, Math.floor((Math.min(...allHrs) - 5) / 5) * 5);
    const maxHr = Math.min(200, Math.ceil((Math.max(...allHrs) + 5) / 5) * 5);

    const maxSpeed = Math.max(14, Math.ceil(safety.maxSpeedKmh));
    const minSpeed = Math.max(0, Math.floor(safety.minSpeedKmh) - 1);
    const maxIncline = Math.max(4, Math.ceil(safety.maxInclinePct + 1));

    const xOf = (t: number) => padL + (t / maxTime) * plotW;
    const yHr = (hr: number) => padT + (1 - (hr - minHr) / Math.max(1, maxHr - minHr)) * plotH1;
    const ySpeed = (spd: number) =>
      padT + (1 - (spd - minSpeed) / Math.max(1, maxSpeed - minSpeed)) * plotH2;
    const yIncline = (inc: number) =>
      padT + (1 - inc / Math.max(1, maxIncline)) * plotH2;

    const buildPath = <T,>(arr: T[], xFn: (d: T) => number, yFn: (d: T) => number) => {
      if (!arr.length) return '';
      const step = arr.length > 350 ? Math.ceil(arr.length / 350) : 1;
      const cmds: string[] = [];
      for (let i = 0; i < arr.length; i += step) {
        const d = arr[i];
        cmds.push(`${i === 0 ? 'M' : 'L'}${xFn(d).toFixed(1)},${yFn(d).toFixed(1)}`);
      }
      const last = arr[arr.length - 1];
      cmds.push(`L${xFn(last).toFixed(1)},${yFn(last).toFixed(1)}`);
      return cmds.join(' ');
    };

    // Block segments based on smart simulation
    const blocks: Array<{
      stepIdx: number;
      startTime: number;
      endTime: number;
      targetType: string;
      targetMin: number;
      targetMax: number;
    }> = [];
    for (const pt of smartSim.points) {
      const last = blocks[blocks.length - 1];
      if (!last || last.stepIdx !== pt.stepIdx) {
        blocks.push({
          stepIdx: pt.stepIdx,
          startTime: pt.timeSec - 1,
          endTime: pt.timeSec,
          targetType: pt.targetType,
          targetMin: pt.targetMin,
          targetMax: pt.targetMax,
        });
      } else {
        last.endTime = pt.timeSec;
      }
    }

    const hrTicks = [minHr, Math.round((minHr + maxHr) / 2), maxHr];
    const timeTicks = [0, 0.25, 0.5, 0.75, 1].map((r) => Math.round(maxTime * r));

    const smartHrPath = buildPath(smartSim.points, (p) => xOf(p.timeSec), (p) => yHr(p.hrBpm));
    const smartSpeedPath = buildPath(smartSim.points, (p) => xOf(p.timeSec), (p) => ySpeed(p.speedKmh));
    const smartInclinePath = buildPath(smartSim.points, (p) => xOf(p.timeSec), (p) => yIncline(p.inclinePct));

    const buildAreaPath = (linePath: string, baselineY: number) => {
      if (!linePath || smartSim.points.length === 0) return '';
      const firstX = xOf(smartSim.points[0].timeSec).toFixed(1);
      const lastX = xOf(smartSim.points[smartSim.points.length - 1].timeSec).toFixed(1);
      return `${linePath} L${lastX},${baselineY.toFixed(1)} L${firstX},${baselineY.toFixed(1)} Z`;
    };

    return {
      W,
      H1,
      H2,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH1,
      plotH2,
      maxTime,
      minHr,
      maxHr,
      minSpeed,
      maxSpeed,
      maxIncline,
      xOf,
      yHr,
      ySpeed,
      yIncline,
      smartHrPath,
      smartHrAreaPath: buildAreaPath(smartHrPath, H1 - padB),
      legacyHrPath: buildPath(legacySim.points, (p) => xOf(p.timeSec), (p) => yHr(p.hrBpm)),
      smartSpeedPath,
      smartSpeedAreaPath: buildAreaPath(smartSpeedPath, H2 - padB),
      legacySpeedPath: buildPath(legacySim.points, (p) => xOf(p.timeSec), (p) => ySpeed(p.speedKmh)),
      smartInclinePath,
      smartInclineAreaPath: buildAreaPath(smartInclinePath, H2 - padB),
      blocks,
      hrTicks,
      timeTicks,
    };
  }, [activeSteps, legacySim.points, legacySim.summary.totalTimeSec, safety.maxInclinePct, safety.maxSpeedKmh, safety.minSpeedKmh, showLegacy, smartSim.points, smartSim.summary.totalTimeSec]);

  const sSum = smartSim.summary;
  const lSum = legacySim.summary;

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <span className="icon-chip">
              <TrendingUp size={16} />
            </span>
            Simulazione Calibrata (Curva Reale)
          </h2>
          <span className="badge badge-hr">72 bpm → 142 bpm @ 6&apos;25&quot;/km</span>
        </div>

        <p style={{ fontSize: '0.82rem', color: 'var(--muted)', margin: '0 0 12px' }}>
          Modello fisiologico a doppia costante (τ₁=32s, τ₂=150s) calibrato sul tuo grafico reale.
          Confronta il controllore <strong>PD + Feed-Forward + Pendenza</strong> (check ogni{' '}
          {safety.hrCheckIntervalSec}s) con la logica precedente (15s / ±0.2 km/h).
        </p>

        <div className="row" style={{ marginBottom: 10 }}>
          <button
            className={`btn btn-sm ${scenario === 'current' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setScenario('current')}
          >
            <Activity size={14} /> Allenamento attuale ({steps.length} blocchi)
          </button>
          <button
            className={`btn btn-sm ${scenario === 'cold_z2' ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setScenario('cold_z2')}
          >
            <Flame size={14} /> Test a freddo: subito Zona 2 (500 m)
          </button>
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            fontSize: '0.8rem',
            color: 'var(--muted)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={showLegacy}
            onChange={(e) => setShowLegacy(e.target.checked)}
          />
          Mostra curva confronto Vecchio controllore (15s / ±0.2 km/h)
        </label>
      </section>

      {/* KPI Comparison */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <span className="icon-chip green">
              <Gauge size={16} />
            </span>
            Nuovo PD + Pendenza vs Vecchio 15s
          </h2>
          <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
            Durata: {formatDuration(sSum.totalTimeSec)} · {sSum.totalDistKm.toFixed(2)} km
          </span>
        </div>

        <div className="kpi-grid">
          <div className="kpi-card">
            <span className="kpi-label">Tempo in Zona FC</span>
            <div className="kpi-values">
              <span className="kpi-smart">{sSum.hrTimeInZonePct}%</span>
              {showLegacy && <span className="kpi-legacy">vs {lSum.hrTimeInZonePct}% vecchio</span>}
            </div>
          </div>

          <div className="kpi-card cyan">
            <span className="kpi-label">Ingresso 1° blocco FC</span>
            <div className="kpi-values">
              <span className="kpi-smart" style={{ color: 'var(--blue)' }}>
                {sSum.firstHrBlockEntrySec !== null ? `${sSum.firstHrBlockEntrySec}s` : 'Mai'}
              </span>
              {showLegacy && (
                <span className="kpi-legacy">
                  vs {lSum.firstHrBlockEntrySec !== null ? `${lSum.firstHrBlockEntrySec}s` : 'Mai'} vecchio
                </span>
              )}
            </div>
          </div>

          <div className="kpi-card rose">
            <span className="kpi-label">Overshoot Massimo</span>
            <div className="kpi-values">
              <span className="kpi-smart" style={{ color: sSum.maxOvershootBpm <= 3 ? 'var(--green)' : 'var(--yellow)' }}>
                +{sSum.maxOvershootBpm} bpm
              </span>
              {showLegacy && <span className="kpi-legacy">vs +{lSum.maxOvershootBpm} bpm vecchio</span>}
            </div>
          </div>

          <div className="kpi-card amber">
            <span className="kpi-label">Pendenza Max Usata</span>
            <div className="kpi-values">
              <span className="kpi-smart" style={{ color: 'var(--amber)' }}>
                {sSum.maxInclineUsedPct.toFixed(1)}%
              </span>
              <span className="kpi-legacy">
                {sSum.speedChangesCount} vel · {sSum.inclineChangesCount} pend
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Chart 1: Heart Rate Curve */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Curva Frequenza Cardiaca (bpm)</h2>
          <div className="row" style={{ gap: 10, fontSize: '0.75rem' }}>
            <span style={{ color: '#f43f5e', fontWeight: 700 }}>━ Nuovo PD</span>
            {showLegacy && <span style={{ color: '#94a3b8' }}>┄ Vecchio 15s</span>}
          </div>
        </div>

        <div className="chart-box">
          <svg
            viewBox={`0 0 ${chartGeometry.W} ${chartGeometry.H1}`}
            className="chart-svg"
            role="img"
            aria-label="Grafico simulazione frequenza cardiaca"
          >
            <defs>
              <linearGradient id="hrAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="rgba(255, 46, 99, 0.34)" />
                <stop offset="100%" stopColor="rgba(255, 46, 99, 0.0)" />
              </linearGradient>
              <filter id="hrLineGlow" x="-10%" y="-20%" width="120%" height="140%">
                <feGaussianBlur stdDeviation="2.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Shaded target HR zones per HR block */}
            {chartGeometry.blocks.map((b) => {
              if (b.targetType !== 'hr_zone') return null;
              const x1 = chartGeometry.xOf(b.startTime);
              const x2 = chartGeometry.xOf(b.endTime);
              const yTop = chartGeometry.yHr(Math.max(b.targetMin, b.targetMax));
              const yBot = chartGeometry.yHr(Math.min(b.targetMin, b.targetMax));
              return (
                <rect
                  key={`zone-${b.stepIdx}`}
                  x={x1}
                  y={yTop}
                  width={Math.max(1, x2 - x1)}
                  height={Math.max(2, yBot - yTop)}
                  fill="rgba(200, 255, 0, 0.13)"
                  stroke="rgba(200, 255, 0, 0.42)"
                  strokeWidth="0.9"
                />
              );
            })}

            {/* Horizontal grid lines */}
            {chartGeometry.hrTicks.map((hr) => {
              const y = chartGeometry.yHr(hr);
              return (
                <g key={`hr-grid-${hr}`}>
                  <line
                    x1={chartGeometry.padL}
                    y1={y}
                    x2={chartGeometry.W - chartGeometry.padR}
                    y2={y}
                    stroke="#1e2433"
                    strokeDasharray="3,3"
                  />
                  <text
                    x={chartGeometry.padL - 6}
                    y={y + 4}
                    textAnchor="end"
                    fill="#98a2b3"
                    fontSize="10"
                  >
                    {hr}
                  </text>
                </g>
              );
            })}

            {/* Vertical block dividers */}
            {chartGeometry.blocks.map((b) => {
              const x = chartGeometry.xOf(b.startTime);
              return (
                <g key={`blk-${b.stepIdx}`}>
                  {b.stepIdx > 0 && (
                    <line
                      x1={x}
                      y1={chartGeometry.padT}
                      x2={x}
                      y2={chartGeometry.H1 - chartGeometry.padB}
                      stroke="#2c3140"
                      strokeDasharray="2,3"
                    />
                  )}
                  <text
                    x={x + 4}
                    y={chartGeometry.padT + 10}
                    fill="#98a2b3"
                    fontSize="9"
                  >
                    #{b.stepIdx + 1}
                  </text>
                </g>
              );
            })}

            {/* Legacy dashed curve */}
            {showLegacy && chartGeometry.legacyHrPath && (
              <path
                d={chartGeometry.legacyHrPath}
                fill="none"
                stroke="#64748b"
                strokeWidth="1.7"
                strokeDasharray="5,4"
              />
            )}

            {/* Smart area & solid glowing curve */}
            {chartGeometry.smartHrAreaPath && (
              <path d={chartGeometry.smartHrAreaPath} fill="url(#hrAreaGrad)" />
            )}
            {chartGeometry.smartHrPath && (
              <path
                d={chartGeometry.smartHrPath}
                fill="none"
                stroke="#ff2e63"
                strokeWidth="2.6"
                strokeLinecap="round"
                filter="url(#hrLineGlow)"
              />
            )}

            {/* Time X axis */}
            {chartGeometry.timeTicks.map((t, i) => (
              <text
                key={`t-${i}`}
                x={chartGeometry.xOf(t)}
                y={chartGeometry.H1 - 7}
                textAnchor="middle"
                fill="#98a2b3"
                fontSize="10"
              >
                {formatDuration(t)}
              </text>
            ))}
          </svg>
        </div>
      </section>

      {/* Chart 2: Speed & Incline */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <span className="icon-chip amber">
              <Mountain size={16} />
            </span>
            Velocità (km/h) &amp; Pendenza (%)
          </h2>
          <div className="row" style={{ gap: 10, fontSize: '0.75rem' }}>
            <span style={{ color: '#00e5ff', fontWeight: 700 }}>━ Velocità</span>
            <span style={{ color: '#ff9f1c', fontWeight: 700 }}>━ Pendenza %</span>
            {showLegacy && <span style={{ color: '#64748b' }}>┄ Vel. vecchia</span>}
          </div>
        </div>

        <div className="chart-box">
          <svg
            viewBox={`0 0 ${chartGeometry.W} ${chartGeometry.H2}`}
            className="chart-svg"
            role="img"
            aria-label="Grafico velocità e pendenza simulate"
          >
            <defs>
              <linearGradient id="speedAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="rgba(0, 229, 255, 0.24)" />
                <stop offset="100%" stopColor="rgba(0, 229, 255, 0.0)" />
              </linearGradient>
              <linearGradient id="inclineAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="rgba(255, 159, 28, 0.24)" />
                <stop offset="100%" stopColor="rgba(255, 159, 28, 0.0)" />
              </linearGradient>
            </defs>
            {[chartGeometry.minSpeed, Math.round((chartGeometry.minSpeed + chartGeometry.maxSpeed) / 2), chartGeometry.maxSpeed].map(
              (spd) => {
                const y = chartGeometry.ySpeed(spd);
                return (
                  <g key={`spd-${spd}`}>
                    <line
                      x1={chartGeometry.padL}
                      y1={y}
                      x2={chartGeometry.W - chartGeometry.padR}
                      y2={y}
                      stroke="#1e2433"
                      strokeDasharray="3,3"
                    />
                    <text
                      x={chartGeometry.padL - 6}
                      y={y + 4}
                      textAnchor="end"
                      fill="#93c5fd"
                      fontSize="10"
                    >
                      {spd}
                    </text>
                  </g>
                );
              },
            )}

            {[0, Math.round(chartGeometry.maxIncline / 2), chartGeometry.maxIncline].map((inc) => {
              const y = chartGeometry.yIncline(inc);
              return (
                <text
                  key={`inc-${inc}`}
                  x={chartGeometry.W - chartGeometry.padR + 6}
                  y={y + 4}
                  textAnchor="start"
                  fill="#fb923c"
                  fontSize="10"
                >
                  {inc}%
                </text>
              );
            })}

            {showLegacy && chartGeometry.legacySpeedPath && (
              <path
                d={chartGeometry.legacySpeedPath}
                fill="none"
                stroke="#64748b"
                strokeWidth="1.5"
                strokeDasharray="4,4"
              />
            )}

            {chartGeometry.smartSpeedAreaPath && (
              <path d={chartGeometry.smartSpeedAreaPath} fill="url(#speedAreaGrad)" />
            )}
            {chartGeometry.smartSpeedPath && (
              <path
                d={chartGeometry.smartSpeedPath}
                fill="none"
                stroke="#00e5ff"
                strokeWidth="2.4"
              />
            )}

            {chartGeometry.smartInclineAreaPath && (
              <path d={chartGeometry.smartInclineAreaPath} fill="url(#inclineAreaGrad)" />
            )}
            {chartGeometry.smartInclinePath && (
              <path
                d={chartGeometry.smartInclinePath}
                fill="none"
                stroke="#ff9f1c"
                strokeWidth="2.3"
              />
            )}

            {chartGeometry.timeTicks.map((t, i) => (
              <text
                key={`t2-${i}`}
                x={chartGeometry.xOf(t)}
                y={chartGeometry.H2 - 7}
                textAnchor="middle"
                fill="#98a2b3"
                fontSize="10"
              >
                {formatDuration(t)}
              </text>
            ))}
          </svg>
        </div>
      </section>

      {/* Per-block Breakdown */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Dettaglio per Blocco (Nuovo vs Vecchio)</h2>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table className="sim-table">
            <thead>
              <tr>
                <th>Blocco</th>
                <th>Target</th>
                <th>In Zona</th>
                <th>Ingresso</th>
                <th>Overshoot</th>
                <th>Vel / Pend Max</th>
              </tr>
            </thead>
            <tbody>
              {sSum.blockStats.map((b, i) => {
                const lb = lSum.blockStats[i];
                return (
                  <tr key={`row-${b.stepIdx}`}>
                    <td>
                      <strong>#{b.stepIdx + 1}</strong> {b.label}
                    </td>
                    <td>
                      {b.targetType === 'pace'
                        ? 'Ritmo'
                        : `${b.targetMin}–${b.targetMax} bpm`}
                    </td>
                    <td>
                      {b.targetType === 'hr_zone' ? (
                        <>
                          <strong style={{ color: 'var(--green)' }}>{b.timeInZonePct}%</strong>
                          {showLegacy && lb && (
                            <span style={{ color: 'var(--muted)' }}> ({lb.timeInZonePct}%)</span>
                          )}
                        </>
                      ) : (
                        'Fisso'
                      )}
                    </td>
                    <td>
                      {b.targetType === 'hr_zone' ? (
                        <>
                          {b.timeToEnterZoneSec !== null ? `${b.timeToEnterZoneSec}s` : '--'}
                          {showLegacy && lb && (
                            <span style={{ color: 'var(--muted)' }}>
                              {' '}
                              ({lb.timeToEnterZoneSec !== null ? `${lb.timeToEnterZoneSec}s` : '--'})
                            </span>
                          )}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {b.targetType === 'hr_zone' ? (
                        <>
                          +{b.maxOvershootBpm}
                          {showLegacy && lb && (
                            <span style={{ color: 'var(--muted)' }}> (+{lb.maxOvershootBpm})</span>
                          )}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {b.avgSpeedKmh.toFixed(1)} km/h · {b.maxInclinePct.toFixed(1)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
