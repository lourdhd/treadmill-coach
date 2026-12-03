import type { TreadmillTelemetry } from '../types/workout';

// Standard Bluetooth SIG FTMS UUIDs
const FTMS_SERVICE_UUID = 0x1826;
const TREADMILL_DATA_UUID = 0x2acd;
const CONTROL_POINT_UUID = 0x2ad9;
const MACHINE_STATUS_UUID = 0x2ada;

// Optional direct Heart Rate Service UUIDs (fallback if treadmill doesn't forward HR)
const HEART_RATE_SERVICE_UUID = 0x180d;
const HEART_RATE_MEASUREMENT_UUID = 0x2a37;

export type LogCallback = (message: string, level?: 'info' | 'warn' | 'error' | 'ble') => void;
export type TelemetryCallback = (partial: Partial<TreadmillTelemetry>) => void;

interface TreadmillDataLayout {
  paceBytes: number;
  energyBytes: number;
}

function expectedTreadmillDataLength(
  flags: number,
  paceBytes: number,
  energyBytes: number,
): number {
  let len = 2;
  if ((flags & 0x0001) === 0) len += 2;
  if ((flags & 0x0002) !== 0) len += 2;
  if ((flags & 0x0004) !== 0) len += 3;
  if ((flags & 0x0008) !== 0) len += 4;
  if ((flags & 0x0010) !== 0) len += 4;
  if ((flags & 0x0020) !== 0) len += paceBytes;
  if ((flags & 0x0040) !== 0) len += paceBytes;
  if ((flags & 0x0080) !== 0) len += energyBytes;
  if ((flags & 0x0100) !== 0) len += 1;
  if ((flags & 0x0200) !== 0) len += 1;
  if ((flags & 0x0400) !== 0) len += 2;
  if ((flags & 0x0800) !== 0) len += 2;
  if ((flags & 0x1000) !== 0) len += 4;
  return len;
}

function resolveTreadmillDataLayout(flags: number, byteLength: number): TreadmillDataLayout {
  const candidates: TreadmillDataLayout[] = [
    { paceBytes: 1, energyBytes: 5 },
    { paceBytes: 2, energyBytes: 5 },
    { paceBytes: 1, energyBytes: 2 },
    { paceBytes: 2, energyBytes: 2 },
  ];
  for (const candidate of candidates) {
    if (expectedTreadmillDataLength(flags, candidate.paceBytes, candidate.energyBytes) === byteLength) {
      return candidate;
    }
  }
  return candidates[0];
}

export class FtmsTreadmillClient {
  private device: BluetoothDevice | null = null;
  private server: BluetoothRemoteGATTServer | null = null;
  private controlPoint: BluetoothRemoteGATTCharacteristic | null = null;
  private hrDevice: BluetoothDevice | null = null;
  private hasControl = false;
  private directHrConnected = false;
  private loggedPacketSignatures = new Set<string>();
  private loggedZeroHrOnce = false;
  private commandQueue: Promise<void> = Promise.resolve();

  private onTelemetry: TelemetryCallback;
  private onLog: LogCallback;

  constructor(onTelemetry: TelemetryCallback, onLog: LogCallback) {
    this.onTelemetry = onTelemetry;
    this.onLog = onLog;
  }

  public isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
  }

  public async connectTreadmill(): Promise<void> {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth non supportato su questo browser. Usa Chrome su Android (HTTPS).');
    }

    this.onLog('Ricerca tapis roulant FTMS (es. Adidas T24c)...', 'ble');

    let device: BluetoothDevice;
    try {
      device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [FTMS_SERVICE_UUID] }],
        optionalServices: [FTMS_SERVICE_UUID, HEART_RATE_SERVICE_UUID],
      });
    } catch (err) {
      const msg = (err as Error)?.message || String(err);
      if (/permissions policy|disallow|security/i.test(msg)) {
        const inFrame = typeof window !== 'undefined' && window.self !== window.top;
        throw new Error(
          inFrame
            ? 'Web Bluetooth bloccato dentro iframe Home Assistant: tocca "Apri fuori da iframe" o apri in Chrome Android.'
            : 'Web Bluetooth bloccato dalla policy di sicurezza del browser/WebView. Apri in Chrome Android (HTTPS).',
        );
      }
      throw err;
    }

    this.device = device;
    this.loggedPacketSignatures.clear();
    this.loggedZeroHrOnce = false;
    device.addEventListener('gattserverdisconnected', this.handleDisconnect);

    this.onLog(`Connessione GATT a ${device.name || 'Tapis FTMS'}...`, 'ble');
    const server = await device.gatt!.connect();
    this.server = server;

    try {
      const gattWithList = server as BluetoothRemoteGATTServer & {
        getPrimaryServices?: () => Promise<Array<{ uuid: string }>>;
      };
      if (typeof gattWithList.getPrimaryServices === 'function') {
        const services = await gattWithList.getPrimaryServices();
        const uuids = services.map((s) => s.uuid).join(', ');
        this.onLog(`Servizi BLE rilevati: ${uuids}`, 'ble');
      }
    } catch {
      // Some platforms restrict listing all services unless declared
    }

    const ftmsService = await server.getPrimaryService(FTMS_SERVICE_UUID);

    // 1. Subscribe to Treadmill Data (0x2ACD)
    const treadmillDataChar = await ftmsService.getCharacteristic(TREADMILL_DATA_UUID);
    treadmillDataChar.addEventListener('characteristicvaluechanged', this.handleTreadmillData);
    await treadmillDataChar.startNotifications();
    this.onLog('Sottoscritto a Treadmill Data (0x2ACD)', 'ble');

    // 2. Subscribe to Fitness Machine Control Point (0x2AD9) for indications
    try {
      const cpChar = await ftmsService.getCharacteristic(CONTROL_POINT_UUID);
      this.controlPoint = cpChar;
      cpChar.addEventListener('characteristicvaluechanged', this.handleControlPointResponse);
      await cpChar.startNotifications();
      this.onLog('Control Point (0x2AD9) pronto', 'ble');
    } catch (err) {
      this.onLog(`Avviso Control Point: ${(err as Error).message}`, 'warn');
    }

    // 3. Subscribe to Fitness Machine Status (0x2ADA) if available
    try {
      const statusChar = await ftmsService.getCharacteristic(MACHINE_STATUS_UUID);
      statusChar.addEventListener('characteristicvaluechanged', this.handleMachineStatus);
      await statusChar.startNotifications();
    } catch {
      // Optional characteristic on some treadmills
    }

    // 4. Subscribe to integrated Heart Rate Service (0x180D -> 0x2A37) if exposed by treadmill
    try {
      const hrService = await server.getPrimaryService(HEART_RATE_SERVICE_UUID);
      const hrChar = await hrService.getCharacteristic(HEART_RATE_MEASUREMENT_UUID);
      hrChar.addEventListener('characteristicvaluechanged', this.handleDirectHeartRate);
      await hrChar.startNotifications();
      this.onLog('Servizio Cardio integrato nel tapis (0x180D/0x2A37) attivo!', 'ble');
    } catch {
      this.onLog(
        'Nessun servizio 0x180D integrato sul tapis (uso FTMS 0x2ACD o fascia diretta)',
        'info',
      );
    }

    this.onTelemetry({
      connected: true,
      deviceName: device.name || 'Adidas T24c (FTMS)',
      source: 'ftms',
    });

    // Request control immediately per FTMS spec
    await this.requestControl();
  }

  public async connectDirectHeartRateStrap(): Promise<void> {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth non supportato.');
    }
    this.onLog('Ricerca fascia cardio BLE (0x180D)...', 'ble');
    const hrDevice = await navigator.bluetooth.requestDevice({
      filters: [{ services: [HEART_RATE_SERVICE_UUID] }],
    });
    this.hrDevice = hrDevice;
    const server = await hrDevice.gatt!.connect();
    const hrService = await server.getPrimaryService(HEART_RATE_SERVICE_UUID);
    const hrChar = await hrService.getCharacteristic(HEART_RATE_MEASUREMENT_UUID);
    hrChar.addEventListener('characteristicvaluechanged', this.handleDirectHeartRate);
    await hrChar.startNotifications();
    this.directHrConnected = true;
    this.onLog(`Fascia cardio diretta connessa: ${hrDevice.name || 'HR Strap'}`, 'ble');
  }

  public disconnect(): void {
    if (this.device?.gatt?.connected) {
      this.device.gatt.disconnect();
    }
    if (this.hrDevice?.gatt?.connected) {
      this.hrDevice.gatt.disconnect();
    }
    this.hasControl = false;
    this.directHrConnected = false;
    this.loggedPacketSignatures.clear();
    this.loggedZeroHrOnce = false;
    this.controlPoint = null;
    this.onTelemetry({
      connected: false,
      source: 'none',
      status: 'idle',
    });
    this.onLog('Disconnesso dal tapis roulant', 'ble');
  }

  private handleDisconnect = (): void => {
    this.hasControl = false;
    this.directHrConnected = false;
    this.loggedPacketSignatures.clear();
    this.loggedZeroHrOnce = false;
    this.controlPoint = null;
    this.onTelemetry({
      connected: false,
      source: 'none',
      status: 'stopped',
    });
    this.onLog('ATTENZIONE: Connessione Bluetooth persa!', 'error');
  };

  /**
   * Parse FTMS Treadmill Data (0x2ACD) according to Bluetooth SIG FTMS v1.0 specification.
   * Note: Bit 0 = 0 means Instantaneous Speed IS present!
   */
  private handleTreadmillData = (event: Event): void => {
    const target = event.target as BluetoothRemoteGATTCharacteristic;
    const data = target.value;
    if (!data || data.byteLength < 2) return;

    const flags = data.getUint16(0, true);
    const { paceBytes, energyBytes } = resolveTreadmillDataLayout(flags, data.byteLength);
    let offset = 2;

    const update: Partial<TreadmillTelemetry> = {};

    // Bit 0: More Data (0 => Instantaneous Speed present, uint16, 0.01 km/h)
    if ((flags & 0x0001) === 0 && offset + 2 <= data.byteLength) {
      const rawSpeed = data.getUint16(offset, true);
      update.speedKmh = Math.round((rawSpeed / 100) * 10) / 10;
      if (update.speedKmh >= 0.5) {
        update.status = 'running';
      }
      offset += 2;
    }

    // Bit 1: Average Speed present (uint16, 0.01 km/h)
    if ((flags & 0x0002) !== 0 && offset + 2 <= data.byteLength) {
      offset += 2;
    }

    // Bit 2: Total Distance present (uint24, 1 meter)
    if ((flags & 0x0004) !== 0 && offset + 3 <= data.byteLength) {
      const b0 = data.getUint8(offset);
      const b1 = data.getUint8(offset + 1);
      const b2 = data.getUint8(offset + 2);
      update.totalDistanceM = b0 | (b1 << 8) | (b2 << 16);
      offset += 3;
    }

    // Bit 3: Inclination & Ramp Angle Setting present (sint16 0.1%, sint16 0.1 deg)
    if ((flags & 0x0008) !== 0 && offset + 4 <= data.byteLength) {
      const rawIncline = data.getInt16(offset, true);
      if (rawIncline !== 0x7fff) {
        update.inclinationPct = rawIncline / 10;
      }
      offset += 4;
    }

    // Bit 4: Elevation Gain present (uint16 pos, uint16 neg)
    if ((flags & 0x0010) !== 0 && offset + 4 <= data.byteLength) {
      offset += 4;
    }

    // Bit 5: Instantaneous Pace present (1 or 2 bytes depending on vendor FTMS firmware)
    if ((flags & 0x0020) !== 0 && offset + paceBytes <= data.byteLength) {
      offset += paceBytes;
    }

    // Bit 6: Average Pace present (1 or 2 bytes depending on vendor FTMS firmware)
    if ((flags & 0x0040) !== 0 && offset + paceBytes <= data.byteLength) {
      offset += paceBytes;
    }

    // Bit 7: Expended Energy present (5 bytes standard or 2 bytes uint16-only vendor variant)
    if ((flags & 0x0080) !== 0 && offset + energyBytes <= data.byteLength) {
      offset += energyBytes;
    }

    // Bit 8: Heart Rate present (uint8, bpm)
    const hasHrBit = (flags & 0x0100) !== 0;
    let rawHr: number | undefined;
    if (hasHrBit && offset + 1 <= data.byteLength) {
      rawHr = data.getUint8(offset);
      if (rawHr > 0 && rawHr < 240) {
        update.heartRateBpm = rawHr;
      } else if (rawHr === 0 && !this.loggedZeroHrOnce && !this.directHrConnected) {
        this.loggedZeroHrOnce = true;
        this.onLog(
          'Tapis invia bit cardio (Bit 8=1) ma valore 0 bpm: verifica che i battiti appaiano sul display del tapis o usa "Collega Fascia BLE diretta".',
          'warn',
        );
      }
      offset += 1;
    }

    // Bit 9: Metabolic Equivalent present (uint8)
    if ((flags & 0x0200) !== 0 && offset + 1 <= data.byteLength) {
      offset += 1;
    }

    // Bit 10: Elapsed Time present (uint16, seconds)
    if ((flags & 0x0400) !== 0 && offset + 2 <= data.byteLength) {
      update.elapsedTimeS = data.getUint16(offset, true);
      offset += 2;
    }

    const sig = `${flags}-${data.byteLength}`;
    if (!this.loggedPacketSignatures.has(sig)) {
      this.loggedPacketSignatures.add(sig);
      const hexBytes = Array.from(
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        (b) => b.toString(16).padStart(2, '0'),
      ).join(' ');
      this.onLog(
        `0x2ACD rx: flags=0x${flags.toString(16).padStart(4, '0')} len=${data.byteLength} hex=${hexBytes} (HR_bit=${hasHrBit ? '1' : '0'}${hasHrBit ? `, rawHR=${rawHr ?? '?'}` : ''}, layout=p${paceBytes}/e${energyBytes})`,
        'ble',
      );
    }

    if (Object.keys(update).length > 0) {
      this.onTelemetry(update);
    }
  };

  private handleDirectHeartRate = (event: Event): void => {
    const target = event.target as BluetoothRemoteGATTCharacteristic;
    const data = target.value;
    if (!data || data.byteLength < 2) return;
    const flags = data.getUint8(0);
    const isUint16 = (flags & 0x01) !== 0;
    const bpm = isUint16 && data.byteLength >= 3 ? data.getUint16(1, true) : data.getUint8(1);
    if (bpm > 0 && bpm < 240) {
      this.onTelemetry({ heartRateBpm: bpm });
    }
  };

  private handleControlPointResponse = (event: Event): void => {
    const target = event.target as BluetoothRemoteGATTCharacteristic;
    const data = target.value;
    if (!data || data.byteLength < 3) return;
    const opCode = data.getUint8(0);
    const reqOpCode = data.getUint8(1);
    const resultCode = data.getUint8(2);
    if (opCode === 0x80) {
      if (resultCode === 0x01) {
        if (reqOpCode === 0x00) this.hasControl = true;
      } else {
        this.onLog(`FTMS CP risposta errore: req=0x${reqOpCode.toString(16)} res=0x${resultCode.toString(16)}`, 'warn');
      }
    }
  };

  private handleMachineStatus = (event: Event): void => {
    const target = event.target as BluetoothRemoteGATTCharacteristic;
    const data = target.value;
    if (!data || data.byteLength < 1) return;
    const statusOp = data.getUint8(0);
    if (statusOp === 0x02) {
      // Stopped or Paused by user on treadmill
      const param = data.byteLength >= 2 ? data.getUint8(1) : 0x01;
      this.onTelemetry({ status: param === 0x02 ? 'paused' : 'stopped' });
      this.onLog(`Tapis: ${param === 0x02 ? 'In pausa' : 'Fermato'} dal pannello fisico`, 'warn');
    } else if (statusOp === 0x04) {
      this.onTelemetry({ status: 'running' });
    } else if (statusOp === 0x03) {
      // Safety key removed
      this.onTelemetry({ status: 'stopped' });
      this.onLog('Chiave di sicurezza rimossa!', 'error');
    }
  };

  private enqueueCommand(fn: () => Promise<void>): Promise<void> {
    this.commandQueue = this.commandQueue.then(fn).catch((err) => {
      this.onLog(`Errore comando BLE: ${(err as Error).message}`, 'error');
    });
    return this.commandQueue;
  }

  private async writeControlPoint(bytes: number[]): Promise<void> {
    if (!this.controlPoint || !this.server?.connected) return;
    const payload = new Uint8Array(bytes);
    if (this.controlPoint.writeValueWithResponse) {
      await this.controlPoint.writeValueWithResponse(payload);
    } else {
      await this.controlPoint.writeValue(payload);
    }
  }

  public async requestControl(): Promise<void> {
    return this.enqueueCommand(async () => {
      await this.writeControlPoint([0x00]);
      this.hasControl = true;
      this.onLog('Controllo FTMS acquisito (0x00)', 'ble');
    });
  }

  public async startOrResume(): Promise<void> {
    return this.enqueueCommand(async () => {
      try {
        if (!this.hasControl) await this.writeControlPoint([0x00]);
        await this.writeControlPoint([0x07]);
        this.onLog('Comando FTMS: Avvia / Riprendi (0x07)', 'ble');
      } catch (err) {
        this.onLog(`Avviso comando FTMS Start/Resume: ${(err as Error).message}`, 'warn');
      }
      this.onTelemetry({ status: 'running' });
    });
  }

  public async pause(): Promise<void> {
    return this.enqueueCommand(async () => {
      try {
        await this.writeControlPoint([0x08, 0x02]);
        this.onLog('Comando FTMS: Pausa (0x08 0x02)', 'ble');
      } catch (err) {
        this.onLog(`Avviso comando FTMS Pausa: ${(err as Error).message}`, 'warn');
      }
      this.onTelemetry({ status: 'paused' });
    });
  }

  public async stop(): Promise<void> {
    return this.enqueueCommand(async () => {
      await this.writeControlPoint([0x08, 0x01]);
      this.onTelemetry({ status: 'stopped' });
      this.onLog('Comando FTMS: Stop (0x08 0x01)', 'ble');
    });
  }

  public async setTargetSpeed(speedKmh: number): Promise<void> {
    const raw = Math.round(speedKmh * 100);
    const low = raw & 0xff;
    const high = (raw >> 8) & 0xff;
    return this.enqueueCommand(async () => {
      if (!this.hasControl) await this.writeControlPoint([0x00]);
      await this.writeControlPoint([0x02, low, high]);
      this.onLog(`Comando FTMS: Velocità -> ${speedKmh.toFixed(1)} km/h`, 'ble');
    });
  }

  public async setTargetInclination(inclinePct: number): Promise<void> {
    const raw = Math.round(inclinePct * 10);
    const low = raw & 0xff;
    const high = (raw >> 8) & 0xff;
    return this.enqueueCommand(async () => {
      if (!this.hasControl) await this.writeControlPoint([0x00]);
      await this.writeControlPoint([0x03, low, high]);
      this.onLog(`Comando FTMS: Pendenza -> ${inclinePct.toFixed(1)}%`, 'ble');
    });
  }
}
