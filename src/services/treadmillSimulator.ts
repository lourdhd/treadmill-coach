import type { LogCallback, TelemetryCallback } from './ftmsBluetooth';
import { clamp, computeCalibratedSteadyHr } from './hrController';

export interface SimSampleSnapshot {
  elapsedTimeS: number;
  totalDistanceM: number;
  heartRateBpm: number;
  speedKmh: number;
  inclinationPct: number;
}

export class TreadmillSimulator {
  private timer: number | null = null;
  private speedKmh = 0;
  private targetSpeedKmh = 9.8;
  private inclinationPct = 0;
  private targetInclinationPct = 0;
  private totalDistanceM = 0;
  private elapsedTimeS = 0;
  private fastHr = 72;
  private slowHr = 72;
  private heartRateBpm = 72;
  private timeScale = 1;
  private status: 'idle' | 'running' | 'paused' | 'stopped' = 'idle';
  private pendingSnapshots: SimSampleSnapshot[] = [];

  private onTelemetry: TelemetryCallback;
  private onLog: LogCallback;

  constructor(onTelemetry: TelemetryCallback, onLog: LogCallback) {
    this.onTelemetry = onTelemetry;
    this.onLog = onLog;
  }

  public connect(): void {
    this.totalDistanceM = 0;
    this.elapsedTimeS = 0;
    this.speedKmh = 0;
    this.inclinationPct = 0;
    this.targetInclinationPct = 0;
    this.fastHr = 72;
    this.slowHr = 72;
    this.heartRateBpm = 72;
    this.status = 'idle';
    this.pendingSnapshots = [];

    this.onTelemetry({
      connected: true,
      deviceName: 'Simulatore Adidas T24c (Calibrato)',
      source: 'simulator',
      speedKmh: 0,
      totalDistanceM: 0,
      elapsedTimeS: 0,
      heartRateBpm: 72,
      inclinationPct: 0,
      status: 'idle',
    });

    this.onLog('Simulatore Adidas T24c connesso (curva FC calibrata da 72 bpm)', 'info');

    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 1000);
  }

  public disconnect(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.status = 'idle';
    this.pendingSnapshots = [];
    this.onTelemetry({
      connected: false,
      source: 'none',
      status: 'idle',
    });
    this.onLog('Simulatore disconnesso', 'info');
  }

  public setTimeScale(scale: number): void {
    this.timeScale = Math.max(1, Math.min(20, Math.round(scale)));
    this.onLog(`Simulatore: velocità tempo ${this.timeScale}x`, 'info');
  }

  public getTimeScale(): number {
    return this.timeScale;
  }

  public consumeSnapshots(): SimSampleSnapshot[] {
    if (this.pendingSnapshots.length === 0) return [];
    const copy = [...this.pendingSnapshots];
    this.pendingSnapshots = [];
    return copy;
  }

  public startOrResume(): void {
    this.status = 'running';
    if (this.speedKmh < 1) {
      this.speedKmh = this.targetSpeedKmh;
    }
    this.onTelemetry({ status: 'running' });
    this.onLog('Simulatore: Avviato', 'info');
  }

  public pause(): void {
    this.status = 'paused';
    this.speedKmh = 0;
    this.onTelemetry({ status: 'paused', speedKmh: 0 });
    this.onLog('Simulatore: In pausa', 'info');
  }

  public stop(): void {
    this.status = 'stopped';
    this.speedKmh = 0;
    this.targetInclinationPct = 0;
    this.pendingSnapshots = [];
    this.onTelemetry({ status: 'stopped', speedKmh: 0 });
    this.onLog('Simulatore: Fermato', 'info');
  }

  public setTargetSpeed(speedKmh: number): void {
    this.targetSpeedKmh = Math.round(speedKmh * 10) / 10;
    this.onLog(`Simulatore: Velocità -> ${this.targetSpeedKmh.toFixed(1)} km/h`, 'ble');
  }

  public setTargetInclination(inclinePct: number): void {
    this.targetInclinationPct = Math.round(inclinePct * 10) / 10;
    this.onLog(`Simulatore: Pendenza -> ${this.targetInclinationPct.toFixed(1)}%`, 'ble');
  }

  private stepOneSecond(): void {
    const alphaFast = 1 - Math.exp(-1 / 32);
    const alphaSlow = 1 - Math.exp(-1 / 150);

    if (this.status === 'running') {
      this.speedKmh += (this.targetSpeedKmh - this.speedKmh) * 0.55;
      const incDelta = clamp(this.targetInclinationPct - this.inclinationPct, -0.4, 0.4);
      this.inclinationPct += incDelta;

      const metersPerSec = (this.speedKmh * 1000) / 3600;
      this.totalDistanceM += metersPerSec;
      this.elapsedTimeS += 1;

      const steadyHr = computeCalibratedSteadyHr(
        this.speedKmh,
        this.inclinationPct,
        this.elapsedTimeS,
      );
      this.fastHr += (steadyHr - this.fastHr) * alphaFast;
      this.slowHr += (steadyHr - this.slowHr) * alphaSlow;

      const noise = (Math.random() - 0.5) * 1.2;
      this.heartRateBpm = Math.round(
        clamp(0.74 * this.fastHr + 0.26 * this.slowHr + noise, 65, 200),
      );

      this.pendingSnapshots.push({
        elapsedTimeS: this.elapsedTimeS,
        totalDistanceM: Math.round(this.totalDistanceM),
        heartRateBpm: this.heartRateBpm,
        speedKmh: Math.round(this.speedKmh * 10) / 10,
        inclinationPct: Math.round(this.inclinationPct * 10) / 10,
      });
      if (this.pendingSnapshots.length > 120) {
        this.pendingSnapshots.shift();
      }
    } else {
      const incDelta = clamp(this.targetInclinationPct - this.inclinationPct, -0.4, 0.4);
      this.inclinationPct += incDelta;
      const resting = 76;
      this.fastHr += (resting - this.fastHr) * (alphaFast * 0.8);
      this.slowHr += (resting - this.slowHr) * (alphaSlow * 0.6);
      this.heartRateBpm = Math.round(clamp(0.74 * this.fastHr + 0.26 * this.slowHr, 65, 200));
    }
  }

  private tick(): void {
    const steps = this.status === 'running' ? this.timeScale : 1;
    for (let i = 0; i < steps; i += 1) {
      this.stepOneSecond();
    }

    this.onTelemetry({
      speedKmh: Math.round(this.speedKmh * 10) / 10,
      totalDistanceM: Math.round(this.totalDistanceM),
      elapsedTimeS: this.elapsedTimeS,
      heartRateBpm: this.heartRateBpm,
      inclinationPct: Math.round(this.inclinationPct * 10) / 10,
      status: this.status,
    });
  }
}
