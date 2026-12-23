#!/usr/bin/env node
/**
 * 1. Verifies exact numerical parity between Python (robot/brain.py + robot/controller.py)
 *    and TypeScript (src/explainers/roadrunner/brain.ts) over 100 synthetic steps (< 1e-4).
 * 2. Runs a 5-second MuJoCo-WASM closed-loop check (stand, drive, crouch, shove) on drive_039.
 */
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { ROADRUNNER_REPO as RR_ROOT, RR_PYTHON } from "./robot-paths.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEBAPP = path.dirname(HERE);
const outDir = fs.mkdtempSync(path.join(tmpdir(), "vr-parity-"));
process.on("exit", () => fs.rmSync(outDir, { recursive: true, force: true }));
execFileSync(
  path.join(WEBAPP, "node_modules/.bin/esbuild"),
  [
    path.join(WEBAPP, "src/explainers/roadrunner/sim.ts"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    `--outfile=${path.join(outDir, "sim.mjs")}`,
  ],
  { stdio: "inherit" },
);
execFileSync(
  path.join(WEBAPP, "node_modules/.bin/esbuild"),
  [
    path.join(WEBAPP, "src/explainers/roadrunner/brain.ts"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    `--outfile=${path.join(outDir, "brain.mjs")}`,
  ],
  { stdio: "inherit" },
);

const { Brain, Controller } = await import(path.join(outDir, "brain.mjs"));
const { RoadRunnerSim } = await import(path.join(outDir, "sim.mjs"));

// 1. Parity test vs Python robot/controller.py
for (const brainId of ["drive_039", "drive_026"]) {
  const pyOut = execFileSync(
    RR_PYTHON,
    [
      "-c",
      `
import json, math, sys
sys.path.insert(0, sys.argv[1])
from brain import Brain
from controller import Controller
b = Brain(sys.argv[2])
c = Controller(b)
c.reset([-0.7388, 0.7388, -0.7388, 0.7388])
out = []
for k in range(100):
    if k == 30: c.set_command(0.10, 0.4, 0.095)
    if k == 70: c.set_command(0.0, 0.0, 0.120)
    g = [0.02 * math.sin(k * 0.15), -0.01 * math.cos(k * 0.2), -0.999]
    gyro = [0.05 * math.sin(k * 0.3), -0.12 * math.cos(k * 0.25), 0.1 * math.sin(k * 0.1)]
    hq = [-0.73 + 0.03 * math.sin(k * 0.2), 0.73 - 0.03 * math.sin(k * 0.2), -0.73 + 0.03 * math.sin(k * 0.2), 0.73 - 0.03 * math.sin(k * 0.2)]
    hv = [0.1 * math.cos(k * 0.2), -0.1 * math.cos(k * 0.2), 0.1 * math.cos(k * 0.2), -0.1 * math.cos(k * 0.2)]
    wv = [1.2 * math.sin(k * 0.1), 1.15 * math.sin(k * 0.1)]
    t, w, a = c.step(g, gyro, hq, hv, wv)
    out.append(a.tolist() + t.tolist())
print(json.dumps(out))
`,
      path.join(RR_ROOT, "robot"),
      path.join(RR_ROOT, "robot/brains", `brain_${brainId}.npz`),
    ],
    { encoding: "utf8" },
  );
  const pySteps = JSON.parse(pyOut);

  const brainJson = JSON.parse(
    fs.readFileSync(path.join(WEBAPP, `public/sim/roadrunner/brains/${brainId}.json`), "utf8"),
  );
  const c = new Controller(new Brain(brainJson));
  c.reset([-0.7388, 0.7388, -0.7388, 0.7388]);

  let maxDiff = 0;
  for (let k = 0; k < 100; k++) {
    if (k === 30) c.setCommand(0.1, 0.4, 0.095);
    if (k === 70) c.setCommand(0.0, 0.0, 0.12);
    const g = [0.02 * Math.sin(k * 0.15), -0.01 * Math.cos(k * 0.2), -0.999];
    const gyro = [0.05 * Math.sin(k * 0.3), -0.12 * Math.cos(k * 0.25), 0.1 * Math.sin(k * 0.1)];
    const hq = [
      -0.73 + 0.03 * Math.sin(k * 0.2),
      0.73 - 0.03 * Math.sin(k * 0.2),
      -0.73 + 0.03 * Math.sin(k * 0.2),
      0.73 - 0.03 * Math.sin(k * 0.2),
    ];
    const hv = [
      0.1 * Math.cos(k * 0.2),
      -0.1 * Math.cos(k * 0.2),
      0.1 * Math.cos(k * 0.2),
      -0.1 * Math.cos(k * 0.2),
    ];
    const wv = [1.2 * Math.sin(k * 0.1), 1.15 * Math.sin(k * 0.1)];
    const { hipTargets, action } = c.step(g, gyro, hq, hv, wv);
    const tsVec = [...action, ...hipTargets];
    for (let i = 0; i < tsVec.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(tsVec[i] - pySteps[k][i]));
    }
  }
  console.log(`Parity [${brainId}]: max_abs_diff = ${maxDiff.toExponential(3)}`);
  if (!Number.isFinite(maxDiff) || maxDiff >= 1e-4) throw new Error(`Parity failed for ${brainId}: ${maxDiff}`);
}

// 2. Closed-loop MuJoCo-WASM tests on drive_039 across all real-robot driving scenarios (gamepad caps + stepping)
const xml = fs.readFileSync(path.join(WEBAPP, "public/sim/roadrunner/roadrunner-physics.xml"), "utf8");
const drive039 = JSON.parse(
  fs.readFileSync(path.join(WEBAPP, "public/sim/roadrunner/brains/drive_039.json"), "utf8"),
);

const scenarios = [
  {
    name: "fwd 0.15 m/s (4s) -> stop (2s)",
    steps: 320,
    goal: (k) => (k >= 20 && k < 220 ? [0.15, 0.0, 0.12] : [0.0, 0.0, 0.12]),
  },
  {
    name: "rev -0.10 m/s (4s) -> stop (2s)",
    steps: 320,
    goal: (k) => (k >= 20 && k < 220 ? [-0.1, 0.0, 0.12] : [0.0, 0.0, 0.12]),
  },
  {
    name: "turn 1.0 rad/s (4s) -> stop (2s)",
    steps: 320,
    goal: (k) => (k >= 20 && k < 220 ? [0.0, 1.0, 0.12] : [0.0, 0.0, 0.12]),
  },
  {
    name: "fwd 0.15 + turn 1.0 + crouch 90mm + 0.20 N.s shove",
    steps: 350,
    goal: (k) => (k >= 20 && k < 220 ? [0.15, 1.0, 0.09] : [0.0, 0.0, 0.09]),
    shoveAt: 175,
  },
];

for (const sc of scenarios) {
  const sim = await RoadRunnerSim.create(xml, drive039);
  let maxPitch = 0;
  let lastSnap;
  for (let step = 0; step < sc.steps; step++) {
    const [s, t, h] = sc.goal(step);
    sim.setGoalCommand(s, t, h);
    if (sc.shoveAt === step) sim.shove(0.2, 1);
    lastSnap = sim.step50Hz();
    maxPitch = Math.max(maxPitch, Math.abs(lastSnap.telemetry.pitchDeg));
    if (lastSnap.telemetry.fallen) {
      throw new Error(`drive_039 fell in "${sc.name}" at step ${step} (t=${lastSnap.telemetry.t.toFixed(2)}s)`);
    }
  }
  if (!Number.isFinite(maxPitch) || maxPitch >= 15) {
    throw new Error(`drive_039 maxPitch=${maxPitch.toFixed(2)}deg >= 15deg in "${sc.name}"`);
  }
  console.log(
    `MuJoCo-WASM [${sc.name}]: survived=true, maxPitch=${maxPitch.toFixed(2)}deg, finalSpeed=${lastSnap.telemetry.forwardSpeed.toFixed(2)}m/s, finalHeight=${lastSnap.telemetry.heightMm.toFixed(1)}mm`,
  );
  sim.dispose();
}
