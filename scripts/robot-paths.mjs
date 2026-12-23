import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const ROADRUNNER_REPO = path.resolve(process.env.ROADRUNNER_REPO || path.join(homedir(), "dev/roadrunner/roadrunner_mini/v1"));
export const ORION_REPO = path.resolve(process.env.ORION_REPO || path.join(homedir(), "dev/cardinal/orionProject/orion"));
const venv = path.join(ROADRUNNER_REPO, "rl/.venv/bin/python");
export const RR_PYTHON = process.env.RR_PYTHON || (existsSync(venv) ? venv : "python3");
