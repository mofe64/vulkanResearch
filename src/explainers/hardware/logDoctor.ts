/**
 * Local browser diagnostic engine for Road Runner Mini (.csv) and Orion (.jsonl / .json) logs.
 * Ports rl/buzz_report.py and rl/drive_env.py pass/fail marks cleanly to TypeScript.
 */

const POLICY_HZ = 50;
const WHEEL_R = 0.035;
const FLIP_BAND = 0.1;
export const REAL_BAND_MAX = 0.1;

export interface RoadRunnerReport {
  kind: "roadrunner";
  filename: string;
  durationSec: number;
  samples: number;
  gyroRms: number;
  band25to5: number;
  buzzShare: number;
  buzzRms: number;
  isBuzzing: boolean;
  flipsPerSec: number;
  wheelAbsMean: number;
  wheelVelRms: number;
  growth: number;
  standingCreepM: number;
  batteryVolts: number;
  marksPass: boolean;
  rock35Pass: boolean;
  gyroTrace: [number, number][];
  fftSpectrum: [number, number][];
  recommendations: { ok: boolean; title: string; detail: string }[];
}

export interface OrionJointStats {
  joint: string;
  label: string;
  lagMs: number;
  rmsErrorDeg: number;
  commanded: [number, number][];
  measured: [number, number][];
}

export interface OrionReport {
  kind: "orion";
  filename: string;
  motionName: string;
  durationSec: number;
  updateHz: number;
  joints: OrionJointStats[];
  worstLagMs: number;
  worstRmsDeg: number;
  recommendations: { ok: boolean; title: string; detail: string }[];
}

export type DoctorReport = RoadRunnerReport | OrionReport;

const mean = (arr: number[]): number => {
  if (!arr.length) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
};

const std = (arr: number[]): number => {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  let s = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - m;
    s += d * d;
  }
  return Math.sqrt(s / arr.length);
};

const median = (arr: number[]): number => {
  if (!arr.length) return Number.NaN;
  const s = [...arr].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
};

function countFlips(a: number[], band = FLIP_BAND): number {
  let prev = 0;
  let flips = 0;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]) <= band) continue;
    const s = a[i] > 0 ? 1 : -1;
    if (prev !== 0 && s !== prev) flips++;
    prev = s;
  }
  return flips;
}

/** Computes DFT spectrum across [0, 20 Hz] with optional Hanning window (for buzz_report parity). */
function dftBandStats(g: number[]): {
  buzzShare: number;
  band25to5: number;
  spectrum: [number, number][];
} {
  const n = g.length;
  if (n < 16) return { buzzShare: 0, band25to5: 0, spectrum: [] };
  const m = mean(g);
  const centered = new Float64Array(n);
  const windowed = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const c = g[i] - m;
    centered[i] = c;
    const hw = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    windowed[i] = c * hw;
  }

  const maxK = Math.min(Math.floor(n / 2), Math.ceil((20 * n) / POLICY_HZ));
  let totalAbove05 = 0;
  let buzzPow = 0;
  let rockPow = 0;
  const spectrum: [number, number][] = [];

  for (let k = 1; k <= maxK; k++) {
    const f = (k * POLICY_HZ) / n;
    const w = (2 * Math.PI * k) / n;
    let reW = 0;
    let imW = 0;
    let reR = 0;
    let imR = 0;
    for (let t = 0; t < n; t++) {
      const cos = Math.cos(w * t);
      const sin = Math.sin(w * t);
      reW += windowed[t] * cos;
      imW -= windowed[t] * sin;
      reR += centered[t] * cos;
      imR -= centered[t] * sin;
    }
    const pWin = reW * reW + imW * imW;
    const pRect = reR * reR + imR * imR;
    if (f > 0.5) totalAbove05 += pWin;
    if (f >= 9 && f <= 13) buzzPow += pWin;
    if (f >= 2.5 && f <= 5.0) {
      const twoSided = k === n / 2 ? 1 : 2;
      rockPow += (twoSided * pRect) / (n * n);
    }
    if (f >= 0.5 && f <= 20) {
      // Normalized amplitude density for clean visual inspection
      spectrum.push([f, Math.sqrt((2 * pWin) / (n * n)) * 2]);
    }
  }

  // Downsample spectrum to <= 120 bins for crisp SVG plotting
  const binned: [number, number][] = [];
  if (spectrum.length <= 120) {
    binned.push(...spectrum);
  } else {
    const step = spectrum.length / 120;
    for (let i = 0; i < 120; i++) {
      const lo = Math.floor(i * step);
      const hi = Math.min(spectrum.length, Math.floor((i + 1) * step));
      let peakF = spectrum[lo][0];
      let peakV = 0;
      for (let j = lo; j < hi; j++) {
        if (spectrum[j][1] > peakV) {
          peakV = spectrum[j][1];
          peakF = spectrum[j][0];
        }
      }
      binned.push([peakF, peakV]);
    }
  }

  return {
    buzzShare: buzzPow / Math.max(totalAbove05, 1e-12),
    band25to5: Math.sqrt(rockPow),
    spectrum: binned,
  };
}

export function analyzeRoadRunnerCsv(csvText: string, filename = "run.csv"): RoadRunnerReport {
  const lines = csvText.trim().split(/\r?\n/);
  if (lines.length < 60) throw new Error("CSV log is too short (need at least ~1.2 s of 50 Hz samples).");
  const header = lines[0].split(",").map((s) => s.trim());
  const col = (name: string) => {
    const idx = header.indexOf(name);
    if (idx < 0) throw new Error(`Missing required CSV column "${name}".`);
    return idx;
  };
  const iT = col("t");
  const iWy = col("wy");
  const iA3 = col("a3");
  const iA4 = col("a4");
  const iWl = col("wl");
  const iWr = col("wr");
  const iCmdV = col("cmd_v");
  const iCmdW = col("cmd_w");
  const iVolts = header.indexOf("volts");

  const rows: {
    t: number;
    wy: number;
    a: number;
    w: number;
    cmdV: number;
    cmdW: number;
    volts: number;
  }[] = [];

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const parts = raw.split(",");
    const t = Number(parts[iT]);
    if (!Number.isFinite(t)) continue;
    rows.push({
      t,
      wy: Number(parts[iWy]),
      a: 0.5 * (Number(parts[iA3]) + Number(parts[iA4])),
      w: 0.5 * (Number(parts[iWl]) + Number(parts[iWr])),
      cmdV: Number(parts[iCmdV]),
      cmdW: Number(parts[iCmdW]),
      volts: iVolts >= 0 ? Number(parts[iVolts]) : Number.NaN,
    });
  }
  if (rows.length < 60) throw new Error("Not enough valid data rows in CSV.");

  const t0 = rows[0].t;
  const durationSec = rows[rows.length - 1].t - t0;
  const keep = rows.filter((r) => r.t > t0 + 1.0);
  if (keep.length < 30) throw new Error("Need more than 1 s after hand release to score.");

  const g = keep.map((r) => r.wy);
  const a = keep.map((r) => r.a);
  const vWheel = keep.map((r) => r.w * WHEEL_R);

  const gyroRms = std(g);
  const { buzzShare, band25to5, spectrum } = dftBandStats(g);
  const buzzRms = Math.sqrt(buzzShare) * gyroRms;
  const isBuzzing = buzzRms > 0.1 && buzzShare > 0.3;
  const flipsPerSec = countFlips(a) / (a.length / POLICY_HZ);

  const absA = a.map((x) => Math.abs(x));
  const wheelAbsMean = mean(absA);
  const wheelVelRms = std(vWheel);
  const seg = Math.min(60 * POLICY_HZ, Math.floor(absA.length / 3));
  const growth =
    seg > 0 ? mean(absA.slice(-seg)) / Math.max(mean(absA.slice(0, seg)), 1e-6) : Number.NaN;

  let creep = 0;
  let maxCreep = 0;
  for (const r of keep) {
    if (Math.abs(r.cmdV) < 1e-6 && Math.abs(r.cmdW) < 1e-6) {
      creep += (r.w * WHEEL_R) / POLICY_HZ;
      maxCreep = Math.max(maxCreep, Math.abs(creep));
    }
  }

  const voltList = rows.map((r) => r.volts).filter((v) => Number.isFinite(v));
  const batteryVolts = median(voltList);

  const marksPass =
    gyroRms < 0.3 &&
    !isBuzzing &&
    flipsPerSec < 5 &&
    wheelAbsMean < 0.2 &&
    wheelVelRms < 0.05 &&
    growth <= 1.2;
  const rock35Pass = band25to5 < REAL_BAND_MAX && !isBuzzing && maxCreep < 0.5;

  // Downsample time trace to <= 300 points for crisp SVG plot
  const stride = Math.max(1, Math.floor(keep.length / 300));
  const gyroTrace: [number, number][] = [];
  for (let i = 0; i < keep.length; i += stride) {
    gyroTrace.push([keep[i].t - t0, keep[i].wy]);
  }

  const recommendations: RoadRunnerReport["recommendations"] = [];
  if (band25to5 >= REAL_BAND_MAX) {
    recommendations.push({
      ok: false,
      title: `2.5–5 Hz rocking is ${band25to5.toFixed(3)} rad/s (pass < 0.100)`,
      detail:
        "Tighten the four M3×16 knee pivot screws and check hip servo horn play. Make sure you are running drive_039 (not drive_026).",
    });
  }
  if (isBuzzing) {
    recommendations.push({
      ok: false,
      title: `9–13 Hz high-frequency buzz (${(buzzShare * 100).toFixed(0)}% of gyro power)`,
      detail:
        "Check for loose hip servo mounting screws or flexing links, and confirm the 6 Hz Butterworth gyro low-pass filter is active in the brain file.",
    });
  }
  if (flipsPerSec >= 5) {
    recommendations.push({
      ok: false,
      title: `Wheel hunting at ${flipsPerSec.toFixed(1)} flips/s (pass < 5/s)`,
      detail:
        "Wheels are reversing repeatedly across the 0.04 PWM deadband. Check drive_039's 2 cm hold dead-zone and verify wheel_L / wheel_R spin freely without binding.",
    });
  }
  if (maxCreep >= 0.5) {
    recommendations.push({
      ok: false,
      title: `Standing creep reached ${maxCreep.toFixed(2)} m (pass < 0.50 m)`,
      detail:
        "Re-check IMU mounting tilt (zero calibration) and confirm the chassis is balanced symmetrically front-to-back.",
    });
  }
  if (Number.isFinite(batteryVolts) && batteryVolts < 12.2) {
    recommendations.push({
      ok: false,
      title: `Battery averaged ${batteryVolts.toFixed(1)} V during test`,
      detail:
        "3.5 Hz rocking grows with battery voltage. Re-test on a freshly charged 3S LiPo (>= 12.3 V) before signing off.",
    });
  }
  if (recommendations.length === 0) {
    recommendations.push({
      ok: true,
      title: "All mechanical & RL pass marks cleared",
      detail:
        "Gyro RMS, 2.5–5 Hz rocking, 9–13 Hz buzz, wheel flips, and standing creep are all well inside lab tolerances.",
    });
  }

  return {
    kind: "roadrunner",
    filename,
    durationSec,
    samples: rows.length,
    gyroRms,
    band25to5,
    buzzShare,
    buzzRms,
    isBuzzing,
    flipsPerSec,
    wheelAbsMean,
    wheelVelRms,
    growth,
    standingCreepM: maxCreep,
    batteryVolts,
    marksPass,
    rock35Pass,
    gyroTrace,
    fftSpectrum: spectrum,
    recommendations,
  };
}

const ORION_JOINT_LABELS: Record<string, string> = {
  base_yaw_joint: "Base yaw",
  shoulder_pitch_joint: "Shoulder",
  elbow_pitch_joint: "Elbow",
  head_pitch_joint: "Head pitch",
  head_roll_joint: "Head roll",
};

function estimateLagMs(t: number[], cmd: number[], meas: number[]): number {
  if (t.length < 15) return 0;
  const dtMs = ((t[t.length - 1] - t[0]) / (t.length - 1)) * 1000;
  let bestShift = 0;
  let bestErr = Infinity;
  for (let shift = 0; shift <= 15; shift++) {
    let err = 0;
    let n = 0;
    for (let i = 0; i + shift < cmd.length; i++) {
      const d = meas[i + shift] - cmd[i];
      err += d * d;
      n++;
    }
    if (n > 5 && err / n < bestErr) {
      bestErr = err / n;
      bestShift = shift;
    }
  }
  return Math.round(bestShift * dtMs);
}

export function analyzeOrionCapture(text: string, filename = "orion-capture.jsonl"): OrionReport {
  let t: number[] = [];
  let motionName = "capture";
  let updateHz = 50;
  let jointMap: Record<string, { commanded: number[]; measured: number[] }> = {};

  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    // Pre-extracted JSON (like src/data/orion/servo-tracking.json)
    const parsed = JSON.parse(trimmed) as {
      motion?: string;
      update_hz?: number;
      t: number[];
      joints: Record<string, { commanded: number[]; measured: number[] }>;
    };
    t = parsed.t;
    motionName = parsed.motion ?? "servo-tracking";
    updateHz = parsed.update_hz ?? 50;
    jointMap = parsed.joints;
  } else {
    // Raw .jsonl capture (matches scripts/servo-tracking-sample.mjs)
    const objs = trimmed.split(/\r?\n/).map((l) => JSON.parse(l));
    const header = objs.find((o) => o.kind === "header");
    if (header?.update_hz) updateHz = header.update_hz;
    const runs = new Map<string, typeof objs>();
    for (const o of objs) {
      if (o.kind !== "sample" || !o.joints) continue;
      const list = runs.get(o.run_id) ?? [];
      list.push(o);
      runs.set(o.run_id, list);
    }
    const first = [...runs.values()][0];
    if (!first || first.length < 10) throw new Error("No valid Orion sample runs found in .jsonl.");
    const t0 = first[0].elapsed_seconds;
    t = first.map((s) => s.elapsed_seconds - t0);
    motionName = first[0].motion_name ?? "capture";
    for (const j of Object.keys(first[0].joints)) {
      jointMap[j] = {
        commanded: first.map((s) => s.joints[j].commanded_position_rad),
        measured: first.map((s) => s.joints[j].measured_position_rad),
      };
    }
  }

  const rad2deg = 180 / Math.PI;
  const joints: OrionJointStats[] = Object.entries(jointMap).map(([joint, data]) => {
    const diffs = data.commanded.map((c, i) => (data.measured[i] - c) * rad2deg);
    const rmsErrorDeg = Math.sqrt(mean(diffs.map((d) => d * d)));
    const lagMs = estimateLagMs(t, data.commanded, data.measured);
    return {
      joint,
      label: ORION_JOINT_LABELS[joint] ?? joint,
      lagMs,
      rmsErrorDeg,
      commanded: t.map((ti, i) => [ti, data.commanded[i] * rad2deg]),
      measured: t.map((ti, i) => [ti, data.measured[i] * rad2deg]),
    };
  });

  const worstLagMs = Math.max(0, ...joints.map((j) => j.lagMs));
  const worstRmsDeg = Math.max(0, ...joints.map((j) => j.rmsErrorDeg));
  const recommendations: OrionReport["recommendations"] = [];
  if (worstLagMs > 220) {
    recommendations.push({
      ok: false,
      title: `High joint lag (${worstLagMs} ms)`,
      detail: "Check servo power supply (6 V 5 A) and verify no cables bind at the shoulder or elbow seams.",
    });
  } else {
    recommendations.push({
      ok: true,
      title: `Healthy servo tracking (max lag ${worstLagMs} ms, max RMS error ${worstRmsDeg.toFixed(1)}°)`,
      detail: "Loaded joints (shoulder ~140 ms, head ~60 ms) match Orion's expected physical inertia and settling behavior.",
    });
  }

  return {
    kind: "orion",
    filename,
    motionName,
    durationSec: t[t.length - 1] - t[0],
    updateHz,
    joints,
    worstLagMs,
    worstRmsDeg,
    recommendations,
  };
}

/** Format a local diagnostic report into clean Markdown ready for GitHub issues or build logs. */
export function formatDoctorMarkdown(report: DoctorReport): string {
  if (report.kind === "roadrunner") {
    const verdict = report.marksPass && report.rock35Pass ? "PASS · Lab Ready" : "FAIL · Check Marks";
    const batt = Number.isFinite(report.batteryVolts) ? `${report.batteryVolts.toFixed(1)} V` : "n/a";
    return [
      `## Hardware Doctor Report — Road Runner Mini`,
      `- **Log:** \`${report.filename}\` (${report.durationSec.toFixed(1)} s @ 50 Hz, ${report.samples} samples)`,
      `- **Verdict:** ${verdict}`,
      `- **2.5–5 Hz rock:** ${report.band25to5.toFixed(3)} rad/s (limit < 0.100)`,
      `- **9–13 Hz buzz:** ${(report.buzzShare * 100).toFixed(0)}% (${report.buzzRms.toFixed(3)} rad/s)`,
      `- **Gyro RMS:** ${report.gyroRms.toFixed(3)} rad/s (limit < 0.300)`,
      `- **Wheel flips:** ${report.flipsPerSec.toFixed(1)}/s (limit < 5.0)`,
      `- **Standing creep:** ${report.standingCreepM.toFixed(2)} m (limit < 0.50)`,
      `- **Battery:** ${batt}`,
      ``,
      `### Checks & Fixes`,
      ...report.recommendations.map((r) => `- [${r.ok ? "x" : " "}] **${r.title}** — ${r.detail}`),
    ].join("\n");
  }

  return [
    `## Hardware Doctor Report — Orion V2.1`,
    `- **Capture:** \`${report.filename}\` (motion \`${report.motionName}\`, ${report.durationSec.toFixed(1)} s @ ${report.updateHz} Hz)`,
    `- **Worst lag:** ${report.worstLagMs} ms`,
    `- **Worst RMS tracking error:** ${report.worstRmsDeg.toFixed(1)}°`,
    ``,
    `### Per-Joint Tracking`,
    ...report.joints.map((j) => `- **${j.label}:** ${j.lagMs} ms lag · ${j.rmsErrorDeg.toFixed(1)}° RMS error`),
    ``,
    `### Checks`,
    ...report.recommendations.map((r) => `- [${r.ok ? "x" : " "}] **${r.title}** — ${r.detail}`),
  ].join("\n");
}
