#!/usr/bin/env node
/**
 * Verifies logDoctor.ts matches rl/buzz_report.py on the two real Road Runner Mini sample logs.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEBAPP = path.dirname(HERE);
const outJs = "/tmp/rr-test/logDoctor.mjs";
fs.mkdirSync("/tmp/rr-test", { recursive: true });

execFileSync(
  path.join(WEBAPP, "node_modules/.bin/esbuild"),
  [
    path.join(WEBAPP, "src/explainers/hardware/logDoctor.ts"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    `--outfile=${outJs}`,
  ],
  { stdio: "inherit" },
);

const { analyzeRoadRunnerCsv } = await import(outJs);

for (const name of ["roadrunner-pass.csv", "roadrunner-rocking.csv"]) {
  const csvPath = path.join(WEBAPP, "public/bench/samples", name);
  const pyOut = execFileSync(
    "/Users/mofe/dev/roadrunner/roadrunner_mini/v1/rl/.venv/bin/python",
    ["/Users/mofe/dev/roadrunner/roadrunner_mini/v1/rl/buzz_report.py", csvPath],
    { encoding: "utf8" },
  );
  const rep = analyzeRoadRunnerCsv(fs.readFileSync(csvPath, "utf8"), name);
  console.log("=== Python buzz_report.py ===");
  process.stdout.write(pyOut);
  console.log("=== TS logDoctor.ts ===");
  console.log(
    `${name}: ${rep.durationSec.toFixed(1)}s, gyroRms=${rep.gyroRms.toFixed(2)}, 9-13Hz=${(rep.buzzShare * 100).toFixed(0)}%, flips=${rep.flipsPerSec.toFixed(1)}/s, 2.5-5Hz=${rep.band25to5.toFixed(3)}, creep=${rep.standingCreepM.toFixed(2)}m, V=${rep.batteryVolts.toFixed(1)}, MARKS=${rep.marksPass ? "PASS" : "FAIL"}, 3.5Hz=${rep.rock35Pass ? "PASS" : "FAIL"}`,
  );
  const pyMarks = pyOut.includes("MARKS PASS");
  const py35 = pyOut.includes("3.5 Hz MARKS PASS");
  if (pyMarks !== rep.marksPass || py35 !== rep.rock35Pass) {
    throw new Error(`Verdict mismatch on ${name}: py(${pyMarks},${py35}) vs ts(${rep.marksPass},${rep.rock35Pass})`);
  }
}
console.log("Log Doctor parity verified: 100% verdict match!");
