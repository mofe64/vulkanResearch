import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { readFileSync } from "node:fs";
import { partNumber, ROADRUNNER_POWER, WIRING_HARNESSES } from "../src/lib/wiring.ts";
import { analyzeOrionCapture, analyzeRoadRunnerCsv, formatDoctorMarkdown } from "../src/explainers/hardware/logDoctor.ts";
import { diagnosticExamples, roadRunnerCsv } from "./diagnostic-examples.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url));
const glb = read("public/models/roadrunner-mini-v1.glb");
const { nodes } = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
const parts = new Set(nodes.map(({ name }) => partNumber(name ?? "")));
const power = WIRING_HARNESSES["roadrunner-mini"].filter((w) => w.group === "power");
assert.deepEqual(power, ROADRUNNER_POWER);
const edges = power.flatMap(({ waypoints }) => {
  for (const { part } of waypoints) assert.ok(parts.has(part), `Missing power component ${part}`);
  return waypoints.slice(1).map(({ part }, i) => `${waypoints[i].part}->${part}`);
});
assert.deepEqual(edges.sort(), [
  "battery->fuse", "fuse->xt60", "xt60->adapter2", "xt60->ubec1", "xt60->ubec2", "ubec1->pi", "ubec2->adapter1",
].sort());
console.log("S72 power branches and GLB part names match the fused harness.");

const t = Array.from({ length: 100 }, (_, i) => i / 50);
const commanded = t.map((s) => 0.2 * Math.sin(6 * s));
const measured = t.map((s) => 0.2 * Math.sin(6 * (s - 0.06)));
const capture = { t, motion: "tracking", update_hz: 50, joints: { head_pitch_joint: { commanded, measured } } };
const samples = t.map((elapsed_seconds, i) => ({
  kind: "sample", run_id: 1, motion_name: capture.motion, elapsed_seconds,
  joints: { head_pitch_joint: { commanded_position_rad: commanded[i], measured_position_rad: measured[i] } },
}));
const jsonl = [
  { kind: "header", update_hz: 50 }, { ...samples[0], run_id: 0 }, ...samples,
  { kind: "summary" }, ...samples.map((s) => ({ ...s, run_id: 2, motion_name: "later" })),
].map((s) => JSON.stringify(s)).join("\r\n\r\n");
const report = analyzeOrionCapture(JSON.stringify(capture, null, 2));
assert.equal(report.worstLagMs, 60);
assert.deepEqual(analyzeOrionCapture(jsonl), report);
assert.throws(() => analyzeOrionCapture('{}\n{'), /line 2/);
assert.throws(() => analyzeOrionCapture(JSON.stringify({ ...capture, joints: {} })), /joint/);
assert.throws(() => analyzeOrionCapture(JSON.stringify({ ...capture, t: t.slice(1) })), /position/);
assert.throws(() => analyzeOrionCapture(jsonl.replaceAll('"measured_position_rad"', '"missing"')), /position/);
assert.ok(analyzeOrionCapture(read("src/data/orion/servo-tracking.json").toString()).joints.length);
console.log("Orion JSON, JSONL, run selection, malformed inputs and bundled capture passed.");

const score = (csv, main, rock, reason) => {
  const result = analyzeRoadRunnerCsv(csv);
  assert.deepEqual([result.marksPass, result.rock35Pass], [main, rock]);
  assert.equal(result.recommendations.every(({ ok }) => ok), main && rock);
  if (reason) assert.match(formatDoctorMarkdown(result), reason);
  return result;
};
const mixed = score(diagnosticExamples["two-frequencies.csv"], true, true);
assert.equal(Math.round(mixed.buzzShare * 100), 27);
assert.ok(mixed.fftSpectrum.every(([f]) => f <= 20));
score(diagnosticExamples["wheel-effort.csv"], false, true, /Mean wheel effort reached/);
score(diagnosticExamples["rock-only.csv"], true, false, /rocking reached/);
score(diagnosticExamples["buzz.csv"], false, false, /9–13 Hz buzz/);
score(roadRunnerCsv((t) => ({ gyro: Math.sin(2 * Math.PI * t) })), false, true, /Gyro RMS reached/);
score(roadRunnerCsv((t) => ({ action: t < 6 ? 0.04 : 0.12 })), false, true, /effort grew/);
score(roadRunnerCsv((_, i) => ({ speed: i % 2 ? -2 : 2 })), false, true, /speed RMS reached/);
score(roadRunnerCsv((_, i) => ({ action: i % 2 ? -0.15 : 0.15 })), false, true, /Wheel hunting/);
score(roadRunnerCsv(() => ({ speed: 2 })), true, false, /creep reached/);
assert.throws(() => analyzeRoadRunnerCsv(roadRunnerCsv(() => ({ gyro: "" }))), /wy on CSV line 2/);
console.log("Road Runner spectrum, verdicts and failure messages passed.");

const missing = path.join(import.meta.dirname, "no-such-robot-repo");
const check = spawnSync(process.execPath, [path.join(import.meta.dirname, "sync-robots.mjs"), "--check"], {
  env: { ...process.env, ORION_REPO: missing, ROADRUNNER_REPO: missing },
  encoding: "utf8",
});
assert.equal(check.status, 1);
assert.match(check.stderr, /Sync unverified: .*no-such-robot-repo/);
assert.doesNotMatch(check.stdout, /UP TO DATE/);
console.log("Sync check rejects missing robot repositories.");
