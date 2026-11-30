/**
 * Live MuJoCo-WASM simulation runner for Road Runner Mini.
 * Mirrors rl/balance_env.py and rl/drive_env.py at 50 Hz (10 x 2 ms substeps per decision).
 * Dynamically imports mujoco-js so non-sim pages pay zero bundle cost.
 */
import type { MainModule, MjData, MjModel } from "mujoco-js";
import { Brain, Controller, DownFilter, type BrainJson } from "./brain";

export const BODY_NAMES = [
  "torso",
  "neck",
  "head",
  "up_f_L",
  "low_f_L",
  "axle_L",
  "wheel_L",
  "up_r_L",
  "low_r_L",
  "up_f_R",
  "low_f_R",
  "axle_R",
  "wheel_R",
  "up_r_R",
  "low_r_R",
] as const;

export type BodyName = (typeof BODY_NAMES)[number];

const HIPS = ["hip_f_L", "hip_r_L", "hip_f_R", "hip_r_R"] as const;
const WHEELS = ["wheel_L", "wheel_R"] as const;
const POLICY_HZ = 50;
const SIM_DT = 0.002;
const SUBSTEPS = 10;
const WHEEL_COUNT = (2 * Math.PI) / 4096;
const WHEEL_TORQUE = 1.85;
const FALL_TILT_RAD = (45 * Math.PI) / 180;

// Real-robot gamepad caps & stair-stepping (robot/gamepad.py, rl/drive_env.py)
const PAD_TURN_MAX = 1.0;
const SPEED_STEP = 0.05;
const TURN_STEP = 0.25;
const STEP_EVERY_TICKS = 10; // 0.2 s at 50 Hz

export interface PlantProfile {
  torsoComX: number;
  wheelGain: number;
  wheelArmScale: number;
  actDelayMs: number;
  hipVelTwoTap: boolean;
}

const DEFAULT_PLANT: PlantProfile = {
  torsoComX: 0,
  wheelGain: 1.0,
  wheelArmScale: 0.25,
  actDelayMs: 20,
  hipVelTwoTap: false,
};

const PLANT_PROFILES: Record<string, PlantProfile> = {
  // rl/README.md: drive_039 trained with real robot balance point, wheel gain, rotor scale, 8-12ms delay & two-tap hip vel
  drive_039: {
    torsoComX: -0.0125,
    wheelGain: 1.15,
    wheelArmScale: 0.5,
    actDelayMs: 10,
    hipVelTwoTap: true,
  },
};

export function plantProfileForBrain(brainId: string): PlantProfile {
  return PLANT_PROFILES[brainId] ?? DEFAULT_PLANT;
}

export interface SimParams {
  actDelayMs: number;    // 0..40 ms (10 ms nominal for drive_039, 20 ms for older, 40 ms stress)
  wheelDeadband: number; // 0..0.06 (nominal 0.04)
  hipSpringK: number;    // 10..40 Nm/rad (nominal 20, hard-plant 10)
  batteryVolts: number;  // 9.4..12.6 V (nominal 11.1)
  freezeHips: boolean;
  comShiftMm?: number;   // -15..+15 mm fore/aft torso CoM offset (nominal 0)
  gyroNoise?: number;    // 0..0.25 rad/s white sensor noise added to gyro (nominal 0)
}

export const DEFAULT_SIM_PARAMS: SimParams = {
  actDelayMs: 10,
  wheelDeadband: 0.04,
  hipSpringK: 20,
  batteryVolts: 11.1,
  freezeHips: false,
  comShiftMm: 0,
  gyroNoise: 0,
};

export function defaultParamsForBrain(brainId: string): SimParams {
  return {
    ...DEFAULT_SIM_PARAMS,
    actDelayMs: plantProfileForBrain(brainId).actDelayMs,
  };
}

export interface BodyPose {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
}

export interface TelemetrySample {
  t: number;
  pitchDeg: number;
  rollDeg: number;
  forwardSpeed: number;
  cmdSpeed: number;
  turnRate: number;
  cmdTurn: number;
  heightMm: number;
  cmdHeightMm: number;
  holdCm: number;
  pitchRate: number;
  wheelPowerL: number;
  wheelPowerR: number;
  rockRms: number;  // 2.5 - 5 Hz gyro-Y RMS (rad/s)
  buzzRms: number;  // 9 - 13 Hz gyro-Y RMS (rad/s)
  fallen: boolean;
  shoving: boolean;
  obs?: {
    pitchDeg: number;
    gyroY: number;
    wheelVel: number;
    hipErrAvg: number;
    actWheelL: number;
    actWheelR: number;
    actHipAvg: number;
  };
}

export interface SimSnapshot {
  telemetry: TelemetrySample;
  bodies: Record<BodyName, BodyPose>;
}

let mujocoPromise: Promise<MainModule> | null = null;
async function getMujoco(): Promise<MainModule> {
  if (!mujocoPromise) {
    mujocoPromise = import("mujoco-js").then((mod) => {
      const load = (mod.default ?? mod) as () => Promise<MainModule>;
      return load();
    });
  }
  return mujocoPromise;
}

/** Bandpass RMS via DFT over a short ring buffer of 50 Hz samples (matches rl/buzz_report.py bands). */
function bandRms(samples: number[], fLo: number, fHi: number, fs = POLICY_HZ): number {
  const n = samples.length;
  if (n < 25) return 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i];
  mean /= n;
  // Parseval power across bins strictly inside [fLo, fHi]
  const kMin = Math.max(1, Math.ceil((fLo * n) / fs));
  const kMax = Math.min(Math.floor(n / 2), Math.floor((fHi * n) / fs));
  if (kMax < kMin) return 0;
  let power = 0;
  for (let k = kMin; k <= kMax; k++) {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * k) / n;
    for (let t = 0; t < n; t++) {
      const v = samples[t] - mean;
      re += v * Math.cos(w * t);
      im -= v * Math.sin(w * t);
    }
    const mag2 = re * re + im * im;
    const scale = k === n / 2 ? 1 : 2;
    power += (scale * mag2) / (n * n);
  }
  return Math.sqrt(power);
}

export class RoadRunnerSim {
  private mj: MainModule;
  private m: MjModel;
  private d: MjData;

  private bodyIds: Record<BodyName, number>;
  private torsoId: number;
  private axleLId: number;
  private axleRId: number;
  private standKeyId: number;
  private gyroAdr: number;
  private accAdr: number;
  private hipQAdr: number[];
  private hipVAdr: number[];
  private wheelQAdr: number[];
  private wheelVAdr: number[];
  private hipActId: number[];
  private wheelActId: number[];
  private headYawActId: number;
  private headPitchActId: number;
  private hipBlId: number[];
  private hipBlDof: number[];
  private filteredActuators: { actId: number; actAdr: number; qAdr: number }[];
  private nominalTorsoIposX: number;
  private nominalWheelArmatureRaw: [number, number];
  private nominalWheelCtrlRange: [[number, number], [number, number]];
  private nominalWheelForceRange: [[number, number], [number, number]];

  private brain!: Brain;
  private plant: PlantProfile = DEFAULT_PLANT;
  private controller!: Controller;
  private downFilter: DownFilter | null = null;
  private downNow: [number, number, number] = [0, 0, -1];
  private wheelPrev: [number, number] | null = null;
  private hipQHist: [number, number, number, number][] = [];
  private actionHistory: Float64Array[] = [];
  private hipTarget: [number, number, number, number] = [0, 0, 0, 0];
  private goalCommand: [number, number, number] = [0, 0, 0.12];
  private goalActive = false;
  private stairNextStep = 0;
  private heightOffset = 0;
  private pendingShove: [number, number, number] | null = null;
  private gyroYHistory: number[] = [];
  private rngState = 0x12345678;
  private lastSenseGyroY = 0;
  private lastSenseWheelV: [number, number] = [0, 0];
  private simSteps = 0;
  private fallen = false;
  params: SimParams;

  private constructor(mj: MainModule, m: MjModel, d: MjData, brainJson: BrainJson, params: SimParams) {
    this.mj = mj;
    this.m = m;
    this.d = d;
    this.params = { ...params };

    const OBJ = mj.mjtObj;
    const idOf = (type: number, name: string): number => {
      const id = mj.mj_name2id(m, type, name);
      if (id < 0) throw new Error(`MuJoCo object not found: ${name}`);
      return id;
    };

    this.bodyIds = Object.fromEntries(BODY_NAMES.map((n) => [n, idOf(OBJ.mjOBJ_BODY.value, n)])) as Record<
      BodyName,
      number
    >;
    this.torsoId = this.bodyIds.torso;
    this.axleLId = this.bodyIds.axle_L;
    this.axleRId = this.bodyIds.axle_R;
    this.standKeyId = idOf(OBJ.mjOBJ_KEY.value, "stand");
    this.gyroAdr = m.sensor_adr[idOf(OBJ.mjOBJ_SENSOR.value, "gyro")];
    this.accAdr = m.sensor_adr[idOf(OBJ.mjOBJ_SENSOR.value, "acc")];

    this.hipQAdr = HIPS.map((n) => m.jnt_qposadr[idOf(OBJ.mjOBJ_JOINT.value, n)]);
    this.hipVAdr = HIPS.map((n) => m.jnt_dofadr[idOf(OBJ.mjOBJ_JOINT.value, n)]);
    this.wheelQAdr = WHEELS.map((n) => m.jnt_qposadr[idOf(OBJ.mjOBJ_JOINT.value, n)]);
    this.wheelVAdr = WHEELS.map((n) => m.jnt_dofadr[idOf(OBJ.mjOBJ_JOINT.value, n)]);

    this.hipActId = HIPS.map((n) => idOf(OBJ.mjOBJ_ACTUATOR.value, n));
    this.wheelActId = WHEELS.map((n) => idOf(OBJ.mjOBJ_ACTUATOR.value, n));
    this.headYawActId = idOf(OBJ.mjOBJ_ACTUATOR.value, "head_yaw");
    this.headPitchActId = idOf(OBJ.mjOBJ_ACTUATOR.value, "head_pitch");

    this.hipBlId = HIPS.map((n) => idOf(OBJ.mjOBJ_JOINT.value, `${n}_backlash`));
    this.hipBlDof = this.hipBlId.map((j) => m.jnt_dofadr[j]);

    this.filteredActuators = [];
    for (let a = 0; a < m.nu; a++) {
      if (m.actuator_dyntype[a] !== 0) {
        const j = m.actuator_trnid[a * 2];
        this.filteredActuators.push({ actId: a, actAdr: m.actuator_actadr[a], qAdr: m.jnt_qposadr[j] });
      }
    }

    // Snapshot XML's unscaled plant constants so per-brain profiles can adjust CoM, rotor armature, and wheel gain cleanly
    this.nominalTorsoIposX = m.body_ipos[this.torsoId * 3 + 0];
    this.nominalWheelArmatureRaw = [m.dof_armature[this.wheelVAdr[0]], m.dof_armature[this.wheelVAdr[1]]];
    this.nominalWheelCtrlRange = [
      [m.actuator_ctrlrange[this.wheelActId[0] * 2], m.actuator_ctrlrange[this.wheelActId[0] * 2 + 1]],
      [m.actuator_ctrlrange[this.wheelActId[1] * 2], m.actuator_ctrlrange[this.wheelActId[1] * 2 + 1]],
    ];
    this.nominalWheelForceRange = [
      [m.actuator_forcerange[this.wheelActId[0] * 2], m.actuator_forcerange[this.wheelActId[0] * 2 + 1]],
      [m.actuator_forcerange[this.wheelActId[1] * 2], m.actuator_forcerange[this.wheelActId[1] * 2 + 1]],
    ];

    this.setBrain(brainJson, false);
    this.reset();
  }

  static async create(xmlText: string, brainJson: BrainJson, params: SimParams = DEFAULT_SIM_PARAMS): Promise<RoadRunnerSim> {
    const mj = await getMujoco();
    try {
      mj.FS.mkdir("/working");
    } catch {
      // already exists
    }
    try {
      mj.FS.mount(mj.MEMFS, { root: "." }, "/working");
    } catch {
      // already mounted
    }
    const xmlPath = `/working/roadrunner_${Math.random().toString(36).slice(2)}.xml`;
    mj.FS.writeFile(xmlPath, xmlText);
    const m = mj.MjModel.loadFromXML(xmlPath);
    if (!m) throw new Error("Failed to load Road Runner MuJoCo model");
    try {
      mj.FS.unlink(xmlPath);
    } catch {
      // ignore
    }
    m.opt.timestep = SIM_DT;
    const d = new mj.MjData(m);
    return new RoadRunnerSim(mj, m, d, brainJson, params);
  }

  setBrain(brainJson: BrainJson, doReset = true): void {
    this.brain = new Brain(brainJson);
    this.plant = plantProfileForBrain(brainJson.id);
    this.controller = new Controller(this.brain);
    this.downFilter = this.brain.meta.imu_tau > 0 ? new DownFilter(this.brain.meta.imu_tau) : null;
    if (doReset) this.reset();
  }

  setParams(patch: Partial<SimParams>): void {
    this.params = { ...this.params, ...patch };
    this.applyPlantParams();
  }

  setCommand(speed: number, turn: number, heightM: number): void {
    this.goalActive = false;
    this.controller.setCommand(speed, turn, heightM);
  }

  /**
   * Matches robot/gamepad.py + rl/drive_env.py (CMD_STAIR=1):
   * caps forward to +0.15 m/s, reverse to -0.10 m/s, turn to +/-1.0 rad/s,
   * and ramps speed in 0.05 m/s and turn in 0.25 rad/s steps at most every 0.2 s (10 ticks).
   */
  setGoalCommand(speed: number, turn: number, heightM: number): void {
    const c = this.brain.meta;
    const clampedSpeed = Math.max(-c.reverse_max, Math.min(c.speed_max, speed));
    const clampedTurn = Math.max(-Math.min(c.turn_max, PAD_TURN_MAX), Math.min(Math.min(c.turn_max, PAD_TURN_MAX), turn));
    const clampedHeight = Math.max(c.height_range[0], Math.min(c.height_range[1], heightM));
    this.goalCommand = [clampedSpeed, clampedTurn, clampedHeight];
    this.goalActive = true;
    // Apply height slider changes immediately while preserving current speed/turn ramp
    if (Math.abs(clampedHeight - this.controller.command[2]) > 1e-6) {
      this.controller.setCommand(this.controller.command[0], this.controller.command[1], clampedHeight);
    }
  }

  shove(impulseNs = 0.22, dir: 1 | -1 = 1): void {
    this.pendingShove = [dir * impulseNs, 0, 0];
  }

  private applyPlantParams(): void {
    const m = this.m;
    m.body_ipos[this.torsoId * 3 + 0] =
      this.nominalTorsoIposX + this.plant.torsoComX + (this.params.comShiftMm ?? 0) * 0.001;
    for (let i = 0; i < 2; i++) {
      m.dof_armature[this.wheelVAdr[i]] = this.nominalWheelArmatureRaw[i] * this.plant.wheelArmScale;
      const a = this.wheelActId[i];
      m.actuator_ctrlrange[a * 2] = this.nominalWheelCtrlRange[i][0] * this.plant.wheelGain;
      m.actuator_ctrlrange[a * 2 + 1] = this.nominalWheelCtrlRange[i][1] * this.plant.wheelGain;
      m.actuator_forcerange[a * 2] = this.nominalWheelForceRange[i][0] * this.plant.wheelGain;
      m.actuator_forcerange[a * 2 + 1] = this.nominalWheelForceRange[i][1] * this.plant.wheelGain;
    }

    const k = this.params.hipSpringK;
    const damp = 2 * 0.15 * Math.sqrt((k * 0.025) / 4);
    for (let i = 0; i < this.hipBlId.length; i++) {
      const j = this.hipBlId[i];
      const dof = this.hipBlDof[i];
      m.jnt_range[j * 2] = -0.2;
      m.jnt_range[j * 2 + 1] = 0.2;
      m.jnt_stiffness[j] = k;
      m.dof_damping[dof] = damp;
    }
  }

  reset(initialLeanRad = 0.02): SimSnapshot {
    const { mj, m, d } = this;
    this.applyPlantParams();
    mj.mj_resetDataKeyframe(m, d, this.standKeyId);
    if (initialLeanRad !== 0) {
      d.qpos[3] = Math.cos(initialLeanRad / 2);
      d.qpos[4] = 0;
      d.qpos[5] = Math.sin(initialLeanRad / 2);
      d.qpos[6] = 0;
    }
    for (const fa of this.filteredActuators) {
      const q = d.qpos[fa.qAdr];
      d.act[fa.actAdr] = q;
      d.ctrl[fa.actId] = q;
    }
    mj.mj_forward(m, d);

    const torsoZ = d.xpos[this.torsoId * 3 + 2];
    const axleZ = 0.5 * (d.xpos[this.axleLId * 3 + 2] + d.xpos[this.axleRId * 3 + 2]);
    this.heightOffset = torsoZ - axleZ - this.brain.meta.height_normal;

    const hipQ = this.readHipQ();
    this.controller.reset(hipQ);
    this.hipTarget = [hipQ[0], hipQ[1], hipQ[2], hipQ[3]];
    this.hipQHist = [hipQ, [...hipQ], [...hipQ], [...hipQ]];
    this.wheelPrev = null;
    this.actionHistory = Array.from({ length: 6 }, () => new Float64Array(4));
    this.gyroYHistory = [];
    this.pendingShove = null;
    this.goalCommand = [0, 0, this.brain.meta.height_normal];
    this.goalActive = false;
    this.stairNextStep = 0;
    this.simSteps = 0;
    this.fallen = false;

    const tg = this.trueGravity();
    if (this.downFilter) {
      this.downFilter.reset(tg);
    }
    this.downNow = tg;
    return this.snapshot(false);
  }

  private trueGravity(): [number, number, number] {
    const base = this.torsoId * 9;
    const xm = this.d.xmat;
    return [-xm[base + 6], -xm[base + 7], -xm[base + 8]];
  }

  private readHipQ(): [number, number, number, number] {
    const q = this.d.qpos;
    return [q[this.hipQAdr[0]], q[this.hipQAdr[1]], q[this.hipQAdr[2]], q[this.hipQAdr[3]]];
  }

  private readHipV(): [number, number, number, number] {
    if (this.plant.hipVelTwoTap) {
      const q0 = this.hipQHist[0];
      const q2 = this.hipQHist[2];
      const halfHz = POLICY_HZ / 2;
      return [
        (q0[0] - q2[0]) * halfHz,
        (q0[1] - q2[1]) * halfHz,
        (q0[2] - q2[2]) * halfHz,
        (q0[3] - q2[3]) * halfHz,
      ];
    }
    const v = this.d.qvel;
    return [v[this.hipVAdr[0]], v[this.hipVAdr[1]], v[this.hipVAdr[2]], v[this.hipVAdr[3]]];
  }

  private nextRandSigned(): number {
    this.rngState = (Math.imul(1664525, this.rngState) + 1013904223) >>> 0;
    return this.rngState / 0x80000000 - 1;
  }

  private readGyro(withNoise = true): [number, number, number] {
    const s = this.d.sensordata;
    const a = this.gyroAdr;
    const sigma = withNoise ? (this.params.gyroNoise ?? 0) : 0;
    if (sigma > 0) {
      const n0 = sigma * (this.nextRandSigned() + this.nextRandSigned()) * 0.866;
      const n1 = sigma * (this.nextRandSigned() + this.nextRandSigned()) * 0.866;
      const n2 = sigma * (this.nextRandSigned() + this.nextRandSigned()) * 0.866;
      return [s[a] + n0, s[a + 1] + n1, s[a + 2] + n2];
    }
    return [s[a], s[a + 1], s[a + 2]];
  }

  private readAccG(): [number, number, number] {
    const s = this.d.sensordata;
    const a = this.accAdr;
    return [s[a] / 9.81, s[a + 1] / 9.81, s[a + 2] / 9.81];
  }

  private senseWheels(): [number, number] {
    const q0 = Math.round(this.d.qpos[this.wheelQAdr[0]] / WHEEL_COUNT) * WHEEL_COUNT;
    const q1 = Math.round(this.d.qpos[this.wheelQAdr[1]] / WHEEL_COUNT) * WHEEL_COUNT;
    let v0 = 0;
    let v1 = 0;
    if (this.wheelPrev) {
      v0 = (q0 - this.wheelPrev[0]) * POLICY_HZ;
      v1 = (q1 - this.wheelPrev[1]) * POLICY_HZ;
    }
    this.wheelPrev = [q0, q1];
    return [v0, v1];
  }

  step50Hz(): SimSnapshot {
    const { mj, m, d } = this;
    if (this.goalActive && this.simSteps >= this.stairNextStep) {
      const [curS, curT, curH] = this.controller.command;
      const [goalS, goalT, goalH] = this.goalCommand;
      const ds = Math.max(-SPEED_STEP, Math.min(SPEED_STEP, goalS - curS));
      const dt = Math.max(-TURN_STEP, Math.min(TURN_STEP, goalT - curT));
      const ns = Math.round((curS + ds) * 1000) / 1000;
      const nt = Math.round((curT + dt) * 1000) / 1000;
      if (Math.abs(ns - curS) > 1e-6 || Math.abs(nt - curT) > 1e-6) {
        this.controller.setCommand(ns, nt, goalH);
        this.stairNextStep = this.simSteps + STEP_EVERY_TICKS;
      } else if (Math.abs(goalH - curH) > 1e-6) {
        this.controller.setCommand(curS, curT, goalH);
      }
    }

    const gyro = this.readGyro(true);
    const hipQ = this.readHipQ();
    const hipV = this.readHipV();
    const wheelV = this.senseWheels();
    this.lastSenseGyroY = gyro[1];
    this.lastSenseWheelV = wheelV;

    const { action } = this.controller.step(this.downNow, gyro, hipQ, hipV, wheelV);

    // Push newest action into delay ring buffer
    this.actionHistory.unshift(action);
    if (this.actionHistory.length > 6) this.actionHistory.pop();

    const delaySteps = Math.max(0, Math.round(this.params.actDelayMs / 1000 / SIM_DT));
    const late = Math.min(this.actionHistory.length - 1, Math.floor(delaySteps / SUBSTEPS));
    const oldSubsteps = delaySteps % SUBSTEPS;
    const oldCtrl = new Float64Array(m.nu);
    for (let i = 0; i < m.nu; i++) oldCtrl[i] = d.ctrl[i];

    const a = this.actionHistory[late];
    const full = this.brain.meta.mirror
      ? [a[0], a[1], a[0], a[1], a[2], a[3]]
      : [a[0], a[1], a[2], a[3], a[4], a[5]];

    const stepLim = this.brain.meta.hip_max_speed / POLICY_HZ;
    const stand = this.controller.stand;
    const nextHips: [number, number, number, number] = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      if (this.params.freezeHips) {
        nextHips[i] = stand[i];
      } else {
        const raw = stand[i] + this.brain.meta.hip_range * full[i];
        const lo = this.hipTarget[i] - stepLim;
        const hi = this.hipTarget[i] + stepLim;
        nextHips[i] = raw < lo ? lo : raw > hi ? hi : raw;
      }
    }
    this.hipTarget = nextHips;

    const newCtrl = new Float64Array(m.nu);
    for (let i = 0; i < 4; i++) newCtrl[this.hipActId[i]] = nextHips[i];

    const wheelStrength = (this.params.batteryVolts / 11.1) * this.plant.wheelGain;
    const db = this.params.wheelDeadband;
    for (let i = 0; i < 2; i++) {
      const p = full[4 + i];
      const pushed = Math.sign(p) * Math.max(Math.abs(p) - db, 0);
      newCtrl[this.wheelActId[i]] = wheelStrength * WHEEL_TORQUE * pushed;
    }
    newCtrl[this.headYawActId] = 0;
    newCtrl[this.headPitchActId] = 0;

    const shoving = this.pendingShove !== null;
    if (this.pendingShove) {
      d.xfrc_applied[this.torsoId * 6 + 0] = this.pendingShove[0] * POLICY_HZ;
      d.xfrc_applied[this.torsoId * 6 + 1] = this.pendingShove[1] * POLICY_HZ;
      d.xfrc_applied[this.torsoId * 6 + 2] = this.pendingShove[2] * POLICY_HZ;
      this.pendingShove = null;
    }

    for (let s = 0; s < SUBSTEPS; s++) {
      const src = s < oldSubsteps ? oldCtrl : newCtrl;
      for (let i = 0; i < m.nu; i++) d.ctrl[i] = src[i];
      mj.mj_step(m, d);
    }

    d.xfrc_applied[this.torsoId * 6 + 0] = 0;
    d.xfrc_applied[this.torsoId * 6 + 1] = 0;
    d.xfrc_applied[this.torsoId * 6 + 2] = 0;

    if (this.downFilter) {
      this.downNow = this.downFilter.update(gyro, this.readAccG(), 1.0 / POLICY_HZ);
    } else {
      this.downNow = this.trueGravity();
    }
    this.hipQHist.unshift(this.readHipQ());
    if (this.hipQHist.length > 4) this.hipQHist.pop();

    const gTrue = this.trueGravity();
    const tilt = Math.acos(Math.max(-1, Math.min(1, -gTrue[2])));
    if (tilt > FALL_TILT_RAD) this.fallen = true;

    const pitchRate = this.readGyro(false)[1];
    this.gyroYHistory.push(pitchRate);
    if (this.gyroYHistory.length > 100) this.gyroYHistory.shift();

    this.simSteps += 1;
    return this.snapshot(shoving);
  }

  private snapshot(shoving: boolean): SimSnapshot {
    const d = this.d;
    const g = this.trueGravity();
    const pitchDeg = (Math.asin(Math.max(-1, Math.min(1, -g[0]))) * 180) / Math.PI;
    const rollDeg = (Math.asin(Math.max(-1, Math.min(1, g[1]))) * 180) / Math.PI;

    const base = this.torsoId * 9;
    const xm = d.xmat;
    let hx = xm[base + 0];
    let hy = xm[base + 3];
    const hNorm = Math.hypot(hx, hy) + 1e-9;
    hx /= hNorm;
    hy /= hNorm;
    const forwardSpeed = hx * d.qvel[0] + hy * d.qvel[1];
    const turnRate = xm[base + 6] * d.qvel[3] + xm[base + 7] * d.qvel[4] + xm[base + 8] * d.qvel[5];

    const torsoZ = d.xpos[this.torsoId * 3 + 2];
    const axleZ = 0.5 * (d.xpos[this.axleLId * 3 + 2] + d.xpos[this.axleRId * 3 + 2]);
    const heightMm = (torsoZ - axleZ - this.heightOffset) * 1000;

    const hipQ = this.readHipQ();
    const stand = this.controller.stand;
    const hipErrAvg =
      0.25 *
      (Math.abs(hipQ[0] - stand[0]) +
        Math.abs(hipQ[1] - stand[1]) +
        Math.abs(hipQ[2] - stand[2]) +
        Math.abs(hipQ[3] - stand[3]));
    const la = this.controller.lastAction;
    const bodies = {} as Record<BodyName, BodyPose>;
    for (const name of BODY_NAMES) {
      const id = this.bodyIds[name];
      const p3 = id * 3;
      const q4 = id * 4;
      bodies[name] = {
        x: d.xpos[p3],
        y: d.xpos[p3 + 1],
        z: d.xpos[p3 + 2],
        qw: d.xquat[q4],
        qx: d.xquat[q4 + 1],
        qy: d.xquat[q4 + 2],
        qz: d.xquat[q4 + 3],
      };
    }

    return {
      telemetry: {
        t: this.simSteps / POLICY_HZ,
        pitchDeg,
        rollDeg,
        forwardSpeed,
        cmdSpeed: this.controller.command[0],
        turnRate,
        cmdTurn: this.controller.command[1],
        heightMm,
        cmdHeightMm: this.controller.command[2] * 1000,
        holdCm: this.controller.hold * 100,
        pitchRate: this.readGyro(false)[1],
        wheelPowerL: la[2] ?? 0,
        wheelPowerR: la[3] ?? 0,
        rockRms: bandRms(this.gyroYHistory, 2.5, 5.0),
        buzzRms: bandRms(this.gyroYHistory, 9.0, 13.0),
        fallen: this.fallen,
        shoving,
        obs: {
          pitchDeg,
          gyroY: this.lastSenseGyroY,
          wheelVel: 0.5 * (this.lastSenseWheelV[0] + this.lastSenseWheelV[1]),
          hipErrAvg,
          actWheelL: la[2] ?? 0,
          actWheelR: la[3] ?? 0,
          actHipAvg: 0.5 * ((la[0] ?? 0) + (la[1] ?? 0)),
        },
      },
      bodies,
    };
  }

  dispose(): void {
    this.d.delete();
    this.m.delete();
  }
}
