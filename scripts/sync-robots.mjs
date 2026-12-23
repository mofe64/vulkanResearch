#!/usr/bin/env node
// --check is read-only. --manifest-only may refresh evidence but cannot bless stale builds.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ORION_REPO, ROADRUNNER_REPO, RR_PYTHON } from "./robot-paths.mjs";

const WEBAPP = path.dirname(import.meta.dirname);
const STATE = path.join(WEBAPP, "scripts/.sync-state.json");
const MANIFEST = path.join(WEBAPP, "src/data/robot-manifest.json");
const sim = "public/sim/roadrunner";
const step = "cad/biped_v02/biped_v02_S72.step";
const brains = ["drive_039", "drive_026", "drive_023", "drive_031"];
const motionData = ["hardware/profiles/v2-joints.json", "motion/config/v2/poses.yaml", "motion/motions/v2/"];

function sha256(file) {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let size;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, size));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

// Include relative names so adding, removing or renaming a motion changes the digest.
// A missing required file or empty directory must never silently drop out of the comparison.
function digest(root, files) {
  const hash = createHash("sha256");
  for (const entry of files) {
    const dir = path.join(root, entry);
    const names = entry.endsWith("/") ? fs.readdirSync(dir, { recursive: true })
      .filter((name) => path.basename(name) !== ".DS_Store" && fs.statSync(path.join(dir, name)).isFile())
      .sort().map((name) => entry + name) : [entry];
    if (!names.length) throw new Error(`Empty input directory ${dir}`);
    for (const name of names) {
      const file = path.join(root, name);
      if (!fs.statSync(file).size) throw new Error(`Empty file ${file}`);
      hash.update(name).update("\0").update(sha256(file));
    }
  }
  return hash.digest("hex");
}

function revision(repo) {
  return execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
}

function inputs() {
  const rr = (files) => digest(ROADRUNNER_REPO, files);
  const web = (files) => digest(WEBAPP, files);
  return {
    cad: [rr([step]), web(["scripts/build-roadrunner-sim-glb.py"])],
    policy: [
      rr(["sim/roadrunner_mini.xml", ...brains.map((id) => `robot/brains/brain_${id}.npz`)]),
      web(["scripts/build-roadrunner-sim.py"]),
    ],
    orion: [
      digest(ORION_REPO, [
        ...motionData, "runtime/src/error.rs", "runtime/src/devices/lighting.rs", "runtime/src/bin/orion-trajectory.rs",
        ...["calibration", "library", "pose", "shared", "style", "trajectory"].map((name) => `runtime/src/motion/${name}.rs`),
      ]),
      web(["scripts/build-motion-wasm.sh", "motion-wasm/Cargo.toml", "motion-wasm/Cargo.lock", "motion-wasm/src/"]),
      revision(ORION_REPO),
    ],
    evidence: [
      revision(ROADRUNNER_REPO),
      rr(["rl/buzz_report.py", "rl/drive_env.py", "rl/balance_env.py", "sim/build_model_v03.py",
        "robot/brain.py", "robot/controller.py", "robot/filters.py"]),
      web(["scripts/verify-roadrunner-parity.mjs", "scripts/verify-log-doctor.mjs", "scripts/diagnostic-examples.mjs",
        "src/explainers/hardware/logDoctor.ts", "src/explainers/roadrunner/brain.ts", "src/explainers/roadrunner/sim.ts",
        "public/bench/samples/roadrunner-pass.csv", "public/bench/samples/roadrunner-rocking.csv",
        "public/models/orion-v2.glb", "public/models/roadrunner-mini-v1.glb",
        "public/media/orion-real.mp4", "public/media/roadrunner-mini-real.mp4"]),
    ],
  };
}

const artifacts = {
  cad: [`${sim}/roadrunner-sim.glb`],
  policy: [`${sim}/roadrunner-physics.xml`, `${sim}/brains/index.json`, ...brains.map((id) => `${sim}/brains/${id}.json`)],
  orion: ["public/learn/orion-trajectory.wasm", "src/data/orion/catalog.json", "src/data/orion/files/"],
};

function outputs(allowMissing = false) {
  const result = {};
  for (const [key, files] of Object.entries(artifacts)) {
    try {
      result[key] = digest(WEBAPP, files);
    } catch (error) {
      if (!allowMissing) throw error;
      console.error(error.message);
      result[key] = null;
    }
  }
  return result;
}

function run(cmd, args) {
  execFileSync(cmd, args, { cwd: WEBAPP, stdio: "inherit" });
}

function buildCad() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "vr-cad-"));
  try {
    const raw = path.join(dir, "raw.glb");
    const python = process.env.CAD_PYTHON || path.join(homedir(), "dev/cardinal/orionProject/orionV2CAD/.cad-venv/bin/python");
    run(python, ["scripts/build-roadrunner-sim-glb.py", path.join(ROADRUNNER_REPO, step), raw, "--no-pack"]);
    fs.mkdirSync(path.join(WEBAPP, sim), { recursive: true });
    const pack = ["-i", raw, "-o", artifacts.cad[0], "-cc", "-kn"];
    if (process.env.GLTFPACK) run(process.env.GLTFPACK, pack);
    else run("npx", ["-y", "gltfpack", ...pack]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runParityChecks() {
  const verify = (file) => execFileSync(process.execPath, ["--experimental-strip-types", `scripts/${file}`], {
    cwd: WEBAPP, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
  });
  const parity = verify("verify-roadrunner-parity.mjs");
  const doctor = verify("verify-log-doctor.mjs");
  const diff = parity.match(/Parity \[drive_039\]: max_abs_diff = ([0-9.e+-]+)/)?.[1];
  const passed = (parity.match(/survived=true/g) ?? []).length;
  const logs = doctor.match(/Log Doctor: ([1-9]\d* logs matched)/)?.[1];
  if (!Number.isFinite(Number(diff)) || passed !== 4 || !logs) throw new Error("Incomplete verification results");
  return { roadrunnerParity: diff, roadrunnerClosedLoop: `${passed}/4 pass`, logDoctorParity: logs };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function makeManifest(source, checks) {
  const catalog = readJson(path.join(WEBAPP, "src/data/orion/catalog.json"));
  const policy = readJson(path.join(WEBAPP, sim, "brains/drive_039.json"));
  if (catalog.revision !== source.orion[2] || !catalog.joints?.length ||
      policy.id !== "drive_039" || !(policy.meta?.policy_hz > 0)) throw new Error("Unexpected catalog or policy metadata");
  if (digest(ORION_REPO, motionData) !== digest(path.join(WEBAPP, "src/data/orion/files"), motionData)) {
    throw new Error("Copied Orion motion data differs from the source");
  }
  const kb = (file) => Math.round(fs.statSync(path.join(WEBAPP, file)).size / 1024);
  return {
    syncedAt: new Date().toISOString().slice(0, 10),
    checks,
    robots: {
      orion: {
        cadRev: "V2.1",
        commit: catalog.revision,
        modelKb: kb("public/models/orion-v2.glb"),
        videoKb: kb("public/media/orion-real.mp4"),
        printedParts: 26,
        servos: catalog.joints.length,
        simEngine: "Rust WASM trajectory compiler",
        repoUrl: "https://github.com/mofe64/orion",
      },
      "roadrunner-mini": {
        cadRev: "S72",
        commit: source.evidence[0],
        brain: policy.id,
        policyHz: policy.meta.policy_hz,
        modelKb: kb("public/models/roadrunner-mini-v1.glb"),
        simGlbKb: kb(artifacts.cad[0]),
        videoKb: kb("public/media/roadrunner-mini-real.mp4"),
        printedParts: 18,
        servos: 8,
        simEngine: "MuJoCo-WASM 2 ms + 50 Hz PPO",
        repoUrl: "https://github.com/mofe64/roadRunnerMiniV1",
      },
    },
  };
}

function sync(mode) {
  const source = inputs();
  let previous;
  try {
    previous = readJson(STATE);
  } catch {
    console.warn("Missing or unreadable sync state.");
  }
  const before = outputs(true);
  const stale = Object.keys(artifacts).filter((key) => mode === "--force" || !before[key] ||
    before[key] !== previous?.outputs?.[key] || !isDeepStrictEqual(source[key], previous?.inputs?.[key]));
  if (mode === "--check") {
    if (stale.length || !isDeepStrictEqual(source, previous?.inputs) || !isDeepStrictEqual(before, previous?.outputs) ||
        !fs.existsSync(MANIFEST) || sha256(MANIFEST) !== previous?.manifest) {
      throw new Error(`STALE (${stale.join(", ") || "evidence or manifest"}). Run npm run sync:robots.`);
    }
    console.log("Sync status: UP TO DATE");
    return;
  }
  if (mode === "--manifest-only" && stale.length) throw new Error(`Rebuild required: ${stale.join(", ")}`);
  if (stale.includes("cad")) buildCad();
  if (stale.includes("policy")) run(RR_PYTHON, ["scripts/build-roadrunner-sim.py", ROADRUNNER_REPO, "--skip-glb"]);
  if (stale.includes("orion")) run("sh", ["scripts/build-motion-wasm.sh", ORION_REPO]);

  const built = outputs();
  const checks = runParityChecks();
  const manifest = makeManifest(source, checks);
  if (!isDeepStrictEqual(source, inputs()) || !isDeepStrictEqual(built, outputs())) {
    throw new Error("Robot inputs or artifacts changed during verification. Run sync again.");
  }
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  const state = { inputs: source, outputs: built, manifest: sha256(MANIFEST) };
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + "\n");
  console.log("Robot artifacts verified", checks);
}

try {
  const [mode, extra] = process.argv.slice(2);
  if (extra || ![undefined, "--check", "--manifest-only", "--force"].includes(mode)) {
    throw new Error("Use one of --check, --manifest-only or --force");
  }
  sync(mode);
} catch (error) {
  console.error("Sync unverified:", error.message);
  process.exitCode = 1;
}
