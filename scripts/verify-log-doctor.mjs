#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { analyzeRoadRunnerCsv } from "../src/explainers/hardware/logDoctor.ts";
import { diagnosticExamples } from "./diagnostic-examples.mjs";
import { ROADRUNNER_REPO, RR_PYTHON } from "./robot-paths.mjs";

// Compare at the precision printed by buzz_report.py. Missing fields are failures.
function compare(line, pattern, actual, digits, name) {
  const expected = Number(line.match(pattern)?.[1]);
  assert.ok(Math.abs(expected - actual) <= 0.5 * 10 ** -digits + 1e-10,
    `${name} ${pattern}: Python ${expected}, browser ${actual}`);
}

const dir = fs.mkdtempSync(path.join(tmpdir(), "vr-logs-"));
try {
  const samples = ["roadrunner-pass.csv", "roadrunner-rocking.csv"].map((name) =>
    path.join(import.meta.dirname, "../public/bench/samples", name));
  for (const [name, csv] of Object.entries(diagnosticExamples)) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, csv);
    samples.push(file);
  }
  const stdout = execFileSync(RR_PYTHON, [path.join(ROADRUNNER_REPO, "rl/buzz_report.py"), ...samples], {
    encoding: "utf8",
  });
  const lines = stdout.trimEnd().split(/\r?\n/);
  assert.equal(lines.length, 2 * samples.length, "Expected two Python results per log");
  for (const [i, file] of samples.entries()) {
    const name = path.basename(file);
    const rep = analyzeRoadRunnerCsv(fs.readFileSync(file, "utf8"), name);
    const [main, rock] = lines.slice(2 * i, 2 * i + 2);
    assert.ok(main.startsWith(`${name}: `) && rock.trimStart().startsWith("3.5 Hz:"));
    const marks = main.match(/  MARKS (PASS|FAIL)$/)?.[1];
    const rocking = rock.match(/  3\.5 Hz MARKS (PASS|FAIL)$/)?.[1];
    assert.equal(marks, rep.marksPass ? "PASS" : "FAIL", `${name} main`);
    assert.equal(rocking, rep.rock35Pass ? "PASS" : "FAIL", `${name} rocking`);
    compare(main, /gyro rms ([\d.]+)/, rep.gyroRms, 2, name);
    compare(main, /9-13 Hz ([\d.]+)/, rep.buzzShare * 100, 0, name);
    compare(main, /band rms ([\d.]+)/, rep.buzzRms, 2, name);
    compare(main, /flips ([\d.]+)/, rep.flipsPerSec, 1, name);
    compare(main, /wheel \|a\| ([\d.]+)/, rep.wheelAbsMean, 2, name);
    compare(main, /wheel speed rms ([\d.]+)/, rep.wheelVelRms, 3, name);
    compare(main, /growth ([\d.]+)/, rep.growth, 1, name);
    compare(rock, /2.5-5 Hz band ([\d.]+)/, rep.band25to5, 3, name);
    compare(rock, /standing creep ([\d.]+)/, rep.standingCreepM, 2, name);
    compare(rock, /battery ([\d.]+)/, rep.batteryVolts, 1, name);
    console.log(`${name} matched (main ${marks}, rocking ${rocking})`);
  }
  console.log(`Log Doctor: ${samples.length} logs matched`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
