#!/usr/bin/env node
/**
 * Master verification gate for Vulkan Research webapp.
 * Runs Road Runner RL parity, Hardware Log Doctor verification, astro check, and astro build.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBAPP = path.resolve(__dirname, "..");

const STEPS = [
  { name: "Wiring and log regressions", cmd: "npm", args: ["run", "verify:regressions"] },
  { name: "Road Runner Python↔TS & MuJoCo Parity", cmd: "node", args: ["scripts/verify-roadrunner-parity.mjs"] },
  { name: "Hardware Log Doctor vs buzz_report.py", cmd: "npm", args: ["run", "verify:doctor"] },
  { name: "Astro TypeScript Diagnostics (astro check)", cmd: "npx", args: ["astro", "check"] },
  { name: "Production Static Build (astro build)", cmd: "npm", args: ["run", "build"] },
];

const results = [];
for (const s of STEPS) {
  console.log(`\n=== ${s.name} ===`);
  const t0 = performance.now();
  const r = spawnSync(s.cmd, s.args, {
    cwd: WEBAPP,
    stdio: "inherit",
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" },
  });
  const ms = Math.round(performance.now() - t0);
  const ok = r.status === 0;
  results.push({ name: s.name, ok, ms });
  if (!ok) {
    console.error(`\nFAILED: ${s.name} (exit ${r.status})`);
    process.exit(r.status || 1);
  }
}

console.log("\n=== Verification Summary ===");
for (const r of results) {
  console.log(`PASS  ${r.name} (${r.ms} ms)`);
}
