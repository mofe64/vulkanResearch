/**
 * Browser WebSerial driver for Feetech STS3215 / ST3215-HS serial bus servos.
 * Ports robot/sts.py cleanly to TypeScript (1,000,000 baud) with a simulated bus fallback
 * for visitors without hardware or on browsers without WebSerial.
 */

export const BAUD = 1_000_000;
export const REG = {
  ID: 0x05,
  MIN_ANGLE: 0x09,
  MAX_ANGLE: 0x0b,
  OFFSET: 0x1f,
  MODE: 0x21,
  TORQUE_ENABLE: 0x28,
  ACC: 0x29,
  GOAL_POS: 0x2a,
  PWM_GOAL: 0x2c,
  LOCK: 0x37,
  PRESENT_POS: 0x38,
  PRESENT_SPEED: 0x3a,
  PRESENT_LOAD: 0x3c,
  PRESENT_VOLT: 0x3e,
  PRESENT_TEMP: 0x3f,
} as const;

export const MODE_POSITION = 0;
export const MODE_SPEED = 1;
export const MODE_PWM = 2;
export const COUNTS_PER_TURN = 4096;

export interface ServoReading {
  id: number;
  posRaw: number;
  deg: number;
  volts: number;
  tempC: number;
  mode: number;
  torque: boolean;
}

export interface ServoBusClient {
  readonly isSimulated: boolean;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  ping(sid: number): Promise<boolean>;
  scan(ids?: number[]): Promise<number[]>;
  setId(oldId: number, newId: number): Promise<boolean>;
  setMode(sid: number, mode: number): Promise<boolean>;
  setTorque(sid: number, on: boolean): Promise<boolean>;
  setGoalPos(sid: number, raw: number): Promise<boolean>;
  readTelemetry(sid: number): Promise<ServoReading | null>;
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface NavigatorWithSerial {
  serial?: {
    requestPort(options?: { filters?: { usbVendorId?: number }[] }): Promise<SerialPortLike>;
  };
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== "undefined" && Boolean((navigator as unknown as NavigatorWithSerial).serial);
}

export function checksum(body: number[]): number {
  let s = 0;
  for (let i = 0; i < body.length; i++) s += body[i];
  return ~s & 0xff;
}

export function buildPacket(sid: number, instr: number, params: number[] = []): Uint8Array {
  const body = [sid, params.length + 2, instr, ...params];
  return new Uint8Array([0xff, 0xff, ...body, checksum(body)]);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class WebSerialStsBus implements ServoBusClient {
  readonly isSimulated = false;
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private rxBuf: number[] = [];
  private busy: Promise<unknown> = Promise.resolve();

  async connect(): Promise<void> {
    const serial = (navigator as unknown as NavigatorWithSerial).serial;
    if (!serial) throw new Error("WebSerial is only supported in Chrome, Edge, or Chromium browsers.");
    const port = await serial.requestPort();
    await port.open({ baudRate: BAUD });
    if (!port.readable || !port.writable) throw new Error("Serial port streams unavailable.");
    this.port = port;
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
    this.rxBuf = [];
    void this.pumpReads();
  }

  private async pumpReads(): Promise<void> {
    try {
      while (this.reader) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          for (let i = 0; i < value.length; i++) this.rxBuf.push(value[i]);
        }
      }
    } catch {
      // port closed
    }
  }

  async disconnect(): Promise<void> {
    try {
      await this.reader?.cancel();
    } catch {
      // ignore
    }
    try {
      this.reader?.releaseLock();
      this.writer?.releaseLock();
    } catch {
      // ignore
    }
    try {
      await this.port?.close();
    } catch {
      // ignore
    }
    this.reader = null;
    this.writer = null;
    this.port = null;
    this.rxBuf = [];
  }

  private queue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.busy.then(fn, fn);
    this.busy = run.catch(() => {});
    return run;
  }

  private async readReply(paramBytes: number, timeoutMs = 28): Promise<number[] | null> {
    const need = 6 + paramBytes;
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      // Strip junk bytes until 0xFF 0xFF header
      while (this.rxBuf.length >= 2 && (this.rxBuf[0] !== 0xff || this.rxBuf[1] !== 0xff)) {
        this.rxBuf.shift();
      }
      if (this.rxBuf.length >= need) {
        const pkt = this.rxBuf.splice(0, need);
        const body = pkt.slice(2, -1);
        if (checksum(body) !== pkt[pkt.length - 1]) return null;
        return pkt.slice(5, 5 + paramBytes);
      }
      await sleep(2);
    }
    return null;
  }

  private async transact(pkt: Uint8Array, replyParams: number, timeoutMs = 28): Promise<number[] | null> {
    if (!this.writer) throw new Error("Not connected to a serial adapter.");
    this.rxBuf = [];
    await this.writer.write(pkt);
    return this.readReply(replyParams, timeoutMs);
  }

  ping(sid: number): Promise<boolean> {
    return this.queue(async () => (await this.transact(buildPacket(sid, 0x01), 0, 18)) !== null);
  }

  async scan(ids: number[] = Array.from({ length: 20 }, (_, i) => i + 1)): Promise<number[]> {
    const found: number[] = [];
    for (const id of ids) {
      if (await this.ping(id)) found.push(id);
    }
    return found;
  }

  readReg(sid: number, addr: number, n: number): Promise<number[] | null> {
    return this.queue(() => this.transact(buildPacket(sid, 0x02, [addr, n]), n));
  }

  writeReg(sid: number, addr: number, data: number[]): Promise<boolean> {
    return this.queue(async () => (await this.transact(buildPacket(sid, 0x03, [addr, ...data]), 0)) !== null);
  }

  async setId(oldId: number, newId: number): Promise<boolean> {
    await this.writeReg(oldId, REG.TORQUE_ENABLE, [0]);
    await this.writeReg(oldId, REG.LOCK, [0]);
    await this.writeReg(oldId, REG.ID, [newId]);
    await sleep(60);
    await this.writeReg(newId, REG.LOCK, [1]);
    return this.ping(newId);
  }

  async setMode(sid: number, mode: number): Promise<boolean> {
    await this.writeReg(sid, REG.TORQUE_ENABLE, [0]);
    await this.writeReg(sid, REG.LOCK, [0]);
    const ok = await this.writeReg(sid, REG.MODE, [mode]);
    await this.writeReg(sid, REG.LOCK, [1]);
    return ok;
  }

  setTorque(sid: number, on: boolean): Promise<boolean> {
    return this.writeReg(sid, REG.TORQUE_ENABLE, [on ? 1 : 0]);
  }

  setGoalPos(sid: number, raw: number): Promise<boolean> {
    const clamped = Math.max(0, Math.min(4095, Math.round(raw)));
    return this.writeReg(sid, REG.GOAL_POS, [clamped & 0xff, (clamped >> 8) & 0xff]);
  }

  async readTelemetry(sid: number): Promise<ServoReading | null> {
    // 8 contiguous bytes from PRESENT_POS (0x38) through PRESENT_TEMP (0x3F)
    const [posBlock, modeBlock, torqueBlock] = await Promise.all([
      this.readReg(sid, REG.PRESENT_POS, 8),
      this.readReg(sid, REG.MODE, 1),
      this.readReg(sid, REG.TORQUE_ENABLE, 1),
    ]);
    if (!posBlock || posBlock.length < 8) return null;
    const posRaw = posBlock[0] | (posBlock[1] << 8);
    const volts = posBlock[6] / 10.0;
    const tempC = posBlock[7];
    return {
      id: sid,
      posRaw,
      deg: ((posRaw - 2048) * 360) / COUNTS_PER_TURN,
      volts,
      tempC,
      mode: modeBlock?.[0] ?? MODE_POSITION,
      torque: Boolean(torqueBlock?.[0] ?? 0),
    };
  }
}

/** In-memory simulated servo bus for testing / learning without physical hardware. */
export class MockStsBus implements ServoBusClient {
  readonly isSimulated = true;
  private servos = new Map<number, ServoReading>();
  private scenario: "fresh" | "wired";
  private busVolts: number;

  constructor(busVolts = 7.4, presetIds: number[] = [1], scenario: "fresh" | "wired" = "fresh") {
    this.busVolts = busVolts;
    this.scenario = scenario;
    this.seed(presetIds);
  }

  seed(ids: number[], volts = this.busVolts): void {
    this.busVolts = volts;
    this.servos.clear();
    const list = this.scenario === "fresh" ? [1] : ids;
    for (const id of list) {
      this.servos.set(id, {
        id,
        posRaw: 2048 + Math.round((Math.random() - 0.5) * 40),
        deg: 0,
        volts,
        tempC: 31 + Math.round(Math.random() * 4),
        mode: id >= 11 ? MODE_PWM : MODE_POSITION,
        torque: false,
      });
    }
  }

  setScenario(scenario: "fresh" | "wired", ids: number[], volts: number): void {
    this.scenario = scenario;
    this.seed(ids, volts);
  }

  async connect(): Promise<void> {
    await sleep(80);
  }

  async disconnect(): Promise<void> {}

  async ping(sid: number): Promise<boolean> {
    return this.servos.has(sid);
  }

  async scan(ids: number[] = Array.from({ length: 20 }, (_, i) => i + 1)): Promise<number[]> {
    await sleep(60);
    return ids.filter((id) => this.servos.has(id));
  }

  async setId(oldId: number, newId: number): Promise<boolean> {
    const cur = this.servos.get(oldId);
    if (!cur) return false;
    this.servos.delete(oldId);
    this.servos.set(newId, { ...cur, id: newId });
    return true;
  }

  async setMode(sid: number, mode: number): Promise<boolean> {
    const cur = this.servos.get(sid);
    if (!cur) return false;
    cur.mode = mode;
    return true;
  }

  async setTorque(sid: number, on: boolean): Promise<boolean> {
    const cur = this.servos.get(sid);
    if (!cur) return false;
    cur.torque = on;
    return true;
  }

  async setGoalPos(sid: number, raw: number): Promise<boolean> {
    const cur = this.servos.get(sid);
    if (!cur) return false;
    const clamped = Math.max(0, Math.min(4095, Math.round(raw)));
    cur.torque = true;
    cur.posRaw = clamped;
    cur.deg = ((clamped - 2048) * 360) / COUNTS_PER_TURN;
    return true;
  }

  async readTelemetry(sid: number): Promise<ServoReading | null> {
    const cur = this.servos.get(sid);
    if (!cur) return null;
    cur.deg = ((cur.posRaw - 2048) * 360) / COUNTS_PER_TURN;
    return { ...cur };
  }
}
