/**
 * Pure-TypeScript port of Road Runner Mini's robot/brain.py, robot/controller.py, and robot/filters.py.
 * Runs the exact same observation pipeline, Butterworth gyro filter, complementary IMU filter,
 * 5-bar lookup table, and 3-layer tanh MLP in the browser at 50 Hz.
 */

export interface BrainMeta {
  run: string;
  n_layers: number;
  n_obs: number;
  n_act: number;
  history: number;
  mirror: number;
  policy_hz: number;
  wheel_r: number;
  hip_range: number;
  hip_max_speed: number;
  gyro_lp: number;
  gyro_notch: number;
  gyro_notch_q: number;
  imu_tau: number;
  wheel_posdiff: number;
  speed_max: number;
  reverse_max: number;
  turn_max: number;
  height_normal: number;
  height_range: [number, number];
  lag_max: number;
  heading_lag_max: number;
  leak: number;
  hold_max: number | null;
}

export interface BrainJson {
  id: string;
  label: string;
  badge: string;
  summary: string;
  meta: BrainMeta;
  pose_h: number[];
  pose_hips: number[][];
  layers: { shape: [number, number]; w: string; b: string }[];
}

export interface BrainCatalogEntry {
  id: string;
  label: string;
  badge: string;
  summary: string;
}

const clip = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function decodeFloat32Base64(b64: string): Float64Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const f32 = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const out = new Float64Array(f32.length);
  for (let i = 0; i < f32.length; i++) out[i] = f32[i];
  return out;
}

function interp1d(x: number, xs: number[], ys: number[][], col: number): number {
  const n = xs.length;
  if (x <= xs[0]) return ys[0][col];
  if (x >= xs[n - 1]) return ys[n - 1][col];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo] || 1);
  return ys[lo][col] * (1 - t) + ys[hi][col] * t;
}

export class GyroLowPass {
  private b: [number, number, number];
  private a: [number, number];
  private z0: [number, number, number] | null = null;
  private z1: [number, number, number] | null = null;

  constructor(cutoffHz: number, rateHz: number) {
    const k = Math.tan((Math.PI * cutoffHz) / rateHz);
    const n = 1.0 / (1.0 + Math.SQRT2 * k + k * k);
    this.b = [k * k * n, 2.0 * k * k * n, k * k * n];
    this.a = [2.0 * (k * k - 1.0) * n, (1.0 - Math.SQRT2 * k + k * k) * n];
  }

  reset(): void {
    this.z0 = null;
    this.z1 = null;
  }

  apply(x: readonly [number, number, number]): [number, number, number] {
    const [b0, b1, b2] = this.b;
    const [a0, a1] = this.a;
    if (!this.z0 || !this.z1) {
      this.z0 = [x[0] * (1 - b0), x[1] * (1 - b0), x[2] * (1 - b0)];
      this.z1 = [x[0] * (b2 - a1), x[1] * (b2 - a1), x[2] * (b2 - a1)];
    }
    const y: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const yi = b0 * x[i] + this.z0[i];
      y[i] = yi;
      this.z0[i] = b1 * x[i] - a0 * yi + this.z1[i];
      this.z1[i] = b2 * x[i] - a1 * yi;
    }
    return y;
  }
}

export class GyroNotch {
  private nb: [number, number, number];
  private na: [number, number];
  private lp: GyroLowPass | null;
  private z0: [number, number, number] | null = null;
  private z1: [number, number, number] | null = null;

  constructor(notchHz: number, q: number, lpHz: number, rateHz: number) {
    const w = (2.0 * Math.PI * notchHz) / rateHz;
    const al = Math.sin(w) / (2.0 * q);
    const c = Math.cos(w);
    const a0 = 1.0 + al;
    this.nb = [1.0 / a0, (-2.0 * c) / a0, 1.0 / a0];
    this.na = [(-2.0 * c) / a0, (1.0 - al) / a0];
    this.lp = lpHz > 0 ? new GyroLowPass(lpHz, rateHz) : null;
  }

  reset(): void {
    this.z0 = null;
    this.z1 = null;
    this.lp?.reset();
  }

  apply(x: readonly [number, number, number]): [number, number, number] {
    const [b0, b1, b2] = this.nb;
    const [a0, a1] = this.na;
    if (!this.z0 || !this.z1) {
      this.z0 = [x[0] * (1 - b0), x[1] * (1 - b0), x[2] * (1 - b0)];
      this.z1 = [x[0] * (b2 - a1), x[1] * (b2 - a1), x[2] * (b2 - a1)];
    }
    const y: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const yi = b0 * x[i] + this.z0[i];
      y[i] = yi;
      this.z0[i] = b1 * x[i] - a0 * yi + this.z1[i];
      this.z1[i] = b2 * x[i] - a1 * yi;
    }
    return this.lp ? this.lp.apply(y) : y;
  }
}

export class DownFilter {
  readonly tau: number;
  down: [number, number, number] | null = null;

  constructor(tau: number) {
    this.tau = tau;
  }

  reset(initial?: [number, number, number]): void {
    this.down = initial ? [initial[0], initial[1], initial[2]] : null;
  }

  update(gyro: readonly [number, number, number], accG: readonly [number, number, number], dt: number): [number, number, number] {
    const normAcc = Math.hypot(accG[0], accG[1], accG[2]) + 1e-9;
    const mx = -accG[0] / normAcc;
    const my = -accG[1] / normAcc;
    const mz = -accG[2] / normAcc;
    if (!this.down) {
      this.down = [mx, my, mz];
    } else {
      const [dx, dy, dz] = this.down;
      // cross(gyro, down)
      const cx = gyro[1] * dz - gyro[2] * dy;
      const cy = gyro[2] * dx - gyro[0] * dz;
      const cz = gyro[0] * dy - gyro[1] * dx;
      const a = dt / this.tau;
      const nx = (1 - a) * (dx - dt * cx) + a * mx;
      const ny = (1 - a) * (dy - dt * cy) + a * my;
      const nz = (1 - a) * (dz - dt * cz) + a * mz;
      const nn = Math.hypot(nx, ny, nz) || 1;
      this.down = [nx / nn, ny / nn, nz / nn];
    }
    return [this.down[0], this.down[1], this.down[2]];
  }
}

export function makeGyroFilter(meta: BrainMeta): GyroLowPass | GyroNotch | null {
  if (meta.gyro_notch > 0) return new GyroNotch(meta.gyro_notch, meta.gyro_notch_q, meta.gyro_lp, meta.policy_hz);
  if (meta.gyro_lp > 0) return new GyroLowPass(meta.gyro_lp, meta.policy_hz);
  return null;
}

export class Brain {
  readonly data: BrainJson;
  readonly meta: BrainMeta;
  private layers: { rows: number; cols: number; w: Float64Array; b: Float64Array }[];

  constructor(data: BrainJson) {
    this.data = data;
    this.meta = data.meta;
    this.layers = data.layers.map((l) => ({
      rows: l.shape[0],
      cols: l.shape[1],
      w: decodeFloat32Base64(l.w),
      b: decodeFloat32Base64(l.b),
    }));
  }

  act(obs: Float32Array | number[]): Float64Array {
    let x = new Float64Array(obs.length);
    for (let i = 0; i < obs.length; i++) x[i] = obs[i];
    for (let li = 0; li < this.layers.length; li++) {
      const { rows, cols, w, b } = this.layers[li];
      const y = new Float64Array(rows);
      const isHidden = li < this.layers.length - 1;
      for (let r = 0; r < rows; r++) {
        let sum = b[r];
        const rowOffset = r * cols;
        for (let c = 0; c < cols; c++) sum += w[rowOffset + c] * x[c];
        y[r] = isHidden ? Math.tanh(sum) : sum;
      }
      x = y;
    }
    for (let i = 0; i < x.length; i++) x[i] = clip(x[i], -1.0, 1.0);
    return x;
  }

  standHips(height: number): [number, number, number, number] {
    const { pose_h, pose_hips } = this.data;
    return [
      interp1d(height, pose_h, pose_hips, 0),
      interp1d(height, pose_h, pose_hips, 1),
      interp1d(height, pose_h, pose_hips, 2),
      interp1d(height, pose_h, pose_hips, 3),
    ];
  }
}

export class Controller {
  readonly brain: Brain;
  readonly meta: BrainMeta;
  readonly hz: number;
  readonly history: number;
  readonly nAct: number;
  readonly mirror: boolean;
  readonly holdMax: number | null;
  command: [number, number, number];
  stand: [number, number, number, number];
  private gyroFilter: GyroLowPass | GyroNotch | null;
  steps = 0;
  lag = 0;
  headingLag = 0;
  hold = 0;
  lastAction: Float64Array;
  hipTarget: [number, number, number, number] = [0, 0, 0, 0];
  private frames: Float32Array[] = [];

  constructor(brain: Brain) {
    this.brain = brain;
    this.meta = brain.meta;
    this.hz = this.meta.policy_hz;
    this.history = this.meta.history;
    this.nAct = this.meta.n_act;
    this.mirror = Boolean(this.meta.mirror);
    this.holdMax = this.meta.hold_max;
    this.command = [0, 0, this.meta.height_normal];
    this.stand = brain.standHips(this.meta.height_normal);
    this.gyroFilter = makeGyroFilter(this.meta);
    this.lastAction = new Float64Array(this.nAct);
  }

  setCommand(speed: number, turn: number, height: number): void {
    const c = this.meta;
    const next: [number, number, number] = [
      clip(speed, -c.reverse_max, c.speed_max),
      clip(turn, -c.turn_max, c.turn_max),
      clip(height, c.height_range[0], c.height_range[1]),
    ];
    if (
      Math.abs(next[0] - this.command[0]) > 1e-8 ||
      Math.abs(next[1] - this.command[1]) > 1e-8 ||
      Math.abs(next[2] - this.command[2]) > 1e-8
    ) {
      this.command = next;
      this.stand = this.brain.standHips(next[2]);
      this.lag = 0;
      this.headingLag = 0;
      this.hold = 0;
    }
  }

  reset(hipQ: readonly [number, number, number, number]): void {
    this.steps = 0;
    this.lag = 0;
    this.headingLag = 0;
    this.hold = 0;
    this.lastAction = new Float64Array(this.nAct);
    this.hipTarget = [hipQ[0], hipQ[1], hipQ[2], hipQ[3]];
    this.frames = [];
    this.gyroFilter?.reset();
  }

  observe(
    gravity: readonly [number, number, number],
    gyroIn: readonly [number, number, number],
    hipQ: readonly [number, number, number, number],
    hipV: readonly [number, number, number, number],
    wheelV: readonly [number, number],
  ): Float32Array {
    const c = this.meta;
    const gyro = this.gyroFilter ? this.gyroFilter.apply(gyroIn) : gyroIn;
    const meanWheelV = 0.5 * (wheelV[0] + wheelV[1]);
    if (this.steps > 0) {
      this.lag = clip(c.leak * this.lag + (this.command[0] - c.wheel_r * meanWheelV) / this.hz, -c.lag_max, c.lag_max);
      this.headingLag = clip(
        c.leak * this.headingLag + (this.command[1] - gyro[2]) / this.hz,
        -c.heading_lag_max,
        c.heading_lag_max,
      );
      if (this.holdMax !== null && this.command[0] === 0.0) {
        this.hold = clip(this.hold + (c.wheel_r * meanWheelV) / this.hz, -this.holdMax, this.holdMax);
      }
    }
    const frameLen = 3 + 3 + 4 + 4 + 2 + 3 + 2 + (this.holdMax !== null ? 1 : 0) + this.nAct;
    const f = new Float32Array(frameLen);
    let k = 0;
    f[k++] = gravity[0];
    f[k++] = gravity[1];
    f[k++] = gravity[2];
    f[k++] = gyro[0];
    f[k++] = gyro[1];
    f[k++] = gyro[2];
    for (let i = 0; i < 4; i++) f[k++] = hipQ[i] - this.stand[i];
    for (let i = 0; i < 4; i++) f[k++] = hipV[i] * 0.1;
    f[k++] = wheelV[0] * 0.1;
    f[k++] = wheelV[1] * 0.1;
    f[k++] = this.command[0] / c.speed_max;
    f[k++] = this.command[1] / c.turn_max;
    f[k++] = (this.command[2] - c.height_normal) / 0.05;
    f[k++] = this.lag / c.lag_max;
    f[k++] = this.headingLag / c.heading_lag_max;
    if (this.holdMax !== null) f[k++] = this.hold / this.holdMax;
    for (let i = 0; i < this.nAct; i++) f[k++] = this.lastAction[i];

    if (this.history === 1) return f;
    if (this.steps === 0) {
      this.frames = Array.from({ length: this.history }, () => f);
    } else {
      this.frames = [f, ...this.frames.slice(0, this.history - 1)];
    }
    const out = new Float32Array(frameLen * this.history);
    for (let i = 0; i < this.history; i++) out.set(this.frames[i], i * frameLen);
    return out;
  }

  step(
    gravity: readonly [number, number, number],
    gyro: readonly [number, number, number],
    hipQ: readonly [number, number, number, number],
    hipV: readonly [number, number, number, number],
    wheelV: readonly [number, number],
  ): {
    hipTargets: [number, number, number, number];
    wheelPower: [number, number];
    action: Float64Array;
    obs: Float32Array;
  } {
    const obs = this.observe(gravity, gyro, hipQ, hipV, wheelV);
    const action = this.brain.act(obs);
    const full = this.mirror
      ? [action[0], action[1], action[0], action[1], action[2], action[3]]
      : [action[0], action[1], action[2], action[3], action[4], action[5]];
    const stepLim = this.meta.hip_max_speed / this.hz;
    const hipTargets: [number, number, number, number] = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const raw = this.stand[i] + this.meta.hip_range * full[i];
      hipTargets[i] = clip(raw, this.hipTarget[i] - stepLim, this.hipTarget[i] + stepLim);
    }
    this.hipTarget = hipTargets;
    this.lastAction = action;
    this.steps += 1;
    return {
      hipTargets,
      wheelPower: [full[4], full[5]],
      action,
      obs,
    };
  }
}
