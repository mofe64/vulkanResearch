import { useEffect, useMemo, useRef, useState } from "react";
import { markChallengeComplete, PROGRESS_EVENT, readAcademyProgress } from "../../lib/academy";
import "../kit/kit.css";
import "./roadrunner-lab.css";

// Exact Road Runner Mini dimensions in mm (sim/build_model_v03.py)
const L1 = 60;
const L2 = 100;
const HIP_DX = 25;
const WHEEL_R = 35;
const LEG_MASS_N = (1.754 * 9.81) / 2; // ~8.60 N vertical load per leg
const STALL_TORQUE = 1.94; // STS3215 Nm

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const deg = (rad: number) => (rad * 180) / Math.PI;

interface FiveBarSolution {
  reachable: boolean;
  reason?: string;
  axle: [number, number];
  kneeF: [number, number];
  kneeR: [number, number];
  thetaF: number; // MuJoCo hip_f angle (rad, + swings backward)
  thetaR: number; // MuJoCo hip_r angle (rad)
  kneeDegF: number;
  kneeDegR: number;
  transDeg: number; // interior angle between L2_f and L2_r at the axle
  nearSingularity: boolean;
  torqueF: number;
  torqueR: number;
}

function solveTwoLinkKnee(
  hip: [number, number],
  axle: [number, number],
  sideSign: 1 | -1, // +1 bends forward (+x), -1 bends backward (-x)
): { ok: boolean; knee: [number, number]; geomAngle: number; kneeDeg: number; d: number } {
  const dx = axle[0] - hip[0];
  const dz = axle[1] - hip[1];
  const d = Math.hypot(dx, dz);
  if (d < Math.abs(L2 - L1) + 2 || d > L1 + L2 - 2) {
    // Project onto max/min reach circle just for graceful rendering
    const dClamped = clamp(d, Math.abs(L2 - L1) + 2, L1 + L2 - 2);
    const ux = d > 1e-6 ? dx / d : 0;
    const uz = d > 1e-6 ? dz / d : 1;
    const tx = ux * dClamped;
    const tz = uz * dClamped;
    const d2 = Math.hypot(tx, tz);
    const phi = Math.atan2(tx, tz);
    const cosA = clamp((L1 * L1 + d2 * d2 - L2 * L2) / (2 * L1 * d2), -1, 1);
    const a = Math.acos(cosA);
    const geomAngle = phi + sideSign * a;
    const cosB = clamp((L1 * L1 + L2 * L2 - d2 * d2) / (2 * L1 * L2), -1, 1);
    return {
      ok: false,
      knee: [hip[0] + L1 * Math.sin(geomAngle), hip[1] + L1 * Math.cos(geomAngle)],
      geomAngle,
      kneeDeg: deg(Math.acos(cosB)),
      d,
    };
  }
  const phi = Math.atan2(dx, dz);
  const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const a = Math.acos(cosA);
  const geomAngle = phi + sideSign * a;
  const cosB = clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);
  return {
    ok: true,
    knee: [hip[0] + L1 * Math.sin(geomAngle), hip[1] + L1 * Math.cos(geomAngle)],
    geomAngle,
    kneeDeg: deg(Math.acos(cosB)),
    d,
  };
}

/** Forward kinematics from two MuJoCo hip angles (thetaF, thetaR) -> axle (x, z) via circle-circle intersection. */
function forwardKinematics(thetaF: number, thetaR: number): [number, number] | null {
  const geomF = -thetaF;
  const geomR = -thetaR;
  const kf: [number, number] = [HIP_DX + L1 * Math.sin(geomF), L1 * Math.cos(geomF)];
  const kr: [number, number] = [-HIP_DX + L1 * Math.sin(geomR), L1 * Math.cos(geomR)];
  const dx = kr[0] - kf[0];
  const dz = kr[1] - kf[1];
  const d = Math.hypot(dx, dz);
  if (d < 4 || d > 2 * L2 - 2) return null;
  const a = d / 2;
  const h = Math.sqrt(Math.max(0, L2 * L2 - a * a));
  const mx = (kf[0] + kr[0]) / 2;
  const mz = (kf[1] + kr[1]) / 2;
  // Choose downward branch (+z)
  const nx = -dz / d;
  const nz = dx / d;
  const c1: [number, number] = [mx + h * nx, mz + h * nz];
  const c2: [number, number] = [mx - h * nx, mz - h * nz];
  return c1[1] >= c2[1] ? c1 : c2;
}

function solveFiveBar(targetX: number, targetZ: number, balOffsetRad: number): FiveBarSolution {
  const fBase = solveTwoLinkKnee([HIP_DX, 0], [targetX, targetZ], 1);
  const rBase = solveTwoLinkKnee([-HIP_DX, 0], [targetX, targetZ], -1);

  let thetaF = -fBase.geomAngle + balOffsetRad;
  let thetaR = -rBase.geomAngle + balOffsetRad;
  let axle: [number, number] = [targetX, targetZ];
  let kneeF = fBase.knee;
  let kneeR = rBase.knee;
  let reachable = fBase.ok && rBase.ok;
  let reason = !reachable ? "Target outside link reach" : undefined;

  if (Math.abs(balOffsetRad) > 1e-4 && reachable) {
    const fk = forwardKinematics(thetaF, thetaR);
    if (!fk) {
      reachable = false;
      reason = "Lower links cannot meet at this balance offset";
    } else {
      axle = fk;
      kneeF = [HIP_DX + L1 * Math.sin(-thetaF), L1 * Math.cos(-thetaF)];
      kneeR = [-HIP_DX + L1 * Math.sin(-thetaR), L1 * Math.cos(-thetaR)];
    }
  }

  const reSolveF = solveTwoLinkKnee([HIP_DX, 0], axle, 1);
  const reSolveR = solveTwoLinkKnee([-HIP_DX, 0], axle, -1);

  // Angle between lower links at the wheel axle (transmission angle)
  const uf = [(kneeF[0] - axle[0]) / L2, (kneeF[1] - axle[1]) / L2];
  const ur = [(kneeR[0] - axle[0]) / L2, (kneeR[1] - axle[1]) / L2];
  const transDeg = deg(Math.acos(clamp(uf[0] * ur[0] + uf[1] * ur[1], -1, 1)));

  // Static servo holding torque via FK finite-difference Jacobian J^T * [0, LEG_MASS_N]
  let torqueF = 0;
  let torqueR = 0;
  const eps = 1e-4;
  const pF1 = forwardKinematics(thetaF + eps, thetaR);
  const pF0 = forwardKinematics(thetaF - eps, thetaR);
  const pR1 = forwardKinematics(thetaF, thetaR + eps);
  const pR0 = forwardKinematics(thetaF, thetaR - eps);
  if (pF1 && pF0 && pR1 && pR0) {
    const dz_dqF = ((pF1[1] - pF0[1]) * 0.001) / (2 * eps);
    const dz_dqR = ((pR1[1] - pR0[1]) * 0.001) / (2 * eps);
    torqueF = Math.abs(dz_dqF * LEG_MASS_N);
    torqueR = Math.abs(dz_dqR * LEG_MASS_N);
  }

  const maxKnee = Math.max(reSolveF.kneeDeg, reSolveR.kneeDeg);
  const nearSingularity = reachable && (maxKnee > 158 || transDeg < 28);

  return {
    reachable,
    reason,
    axle,
    kneeF,
    kneeR,
    thetaF,
    thetaR,
    kneeDegF: reSolveF.kneeDeg,
    kneeDegR: reSolveR.kneeDeg,
    transDeg,
    nearSingularity,
    torqueF,
    torqueR,
  };
}

export default function FiveBarLab() {
  const [targetX, setTargetX] = useState(0);
  const [targetZ, setTargetZ] = useState(120);
  const [balOffset, setBalOffset] = useState(0);
  const [challengeDone, setChallengeDone] = useState(false);

  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const sync = () => {
      setChallengeDone(readAcademyProgress().completedChallenges.includes("fivebar-crouch"));
    };
    sync();
    window.addEventListener(PROGRESS_EVENT, sync);
    return () => window.removeEventListener(PROGRESS_EVENT, sync);
  }, []);

  const sol = useMemo(() => solveFiveBar(targetX, targetZ, balOffset), [targetX, targetZ, balOffset]);

  useEffect(() => {
    if (
      !challengeDone &&
      sol.reachable &&
      !sol.nearSingularity &&
      Math.abs(sol.axle[0]) <= 3 &&
      sol.axle[1] >= 85 &&
      sol.axle[1] <= 95 &&
      sol.transDeg >= 45
    ) {
      markChallengeComplete("fivebar-crouch");
      setChallengeDone(true);
    }
  }, [challengeDone, sol]);

  // Sample reachable points once for subtle workspace outline
  const workspaceDots = useMemo(() => {
    const pts: [number, number][] = [];
    for (let x = -72; x <= 72; x += 9) {
      for (let z = 56; z <= 160; z += 9) {
        const s = solveFiveBar(x, z, 0);
        if (s.reachable) pts.push([x, z]);
      }
    }
    return pts;
  }, []);

  // SVG mapping: 1 mm = 2.0 px, origin at (260, 86)
  const OX = 260;
  const OZ = 86;
  const SC = 1.9;
  const sx = (xMm: number) => OX + xMm * SC;
  const sy = (zMm: number) => OZ + zMm * SC;

  const updateFromPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const vx = ((e.clientX - rect.left) / rect.width) * 520;
    const vy = ((e.clientY - rect.top) / rect.height) * 340;
    const xMm = clamp(Math.round((vx - OX) / SC), -55, 55);
    const zMm = clamp(Math.round((vy - OZ) / SC), 60, 156);
    setBalOffset(0);
    setTargetX(xMm);
    setTargetZ(zMm);
  };

  const applyPreset = (x: number, z: number) => {
    setBalOffset(0);
    setTargetX(x);
    setTargetZ(z);
  };

  const statusText = !sol.reachable
    ? "Out of reach"
    : sol.nearSingularity
      ? "Near singularity"
      : "Nominal";

  return (
    <figure className="lx">
      <div className="lx-body">
        <div className="lx-row">
          <span className="lx-label">Five-bar IK</span>
          <button type="button" className="lx-btn" onClick={() => applyPreset(0, 80)}>
            Crouch (80 mm)
          </button>
          <button type="button" className="lx-btn" onClick={() => applyPreset(0, 120)}>
            Stand (120 mm)
          </button>
          <button type="button" className="lx-btn" onClick={() => applyPreset(0, 135)}>
            Tall (135 mm)
          </button>
          <button type="button" className="lx-btn" onClick={() => applyPreset(0, 152)}>
            Singularity (152 mm)
          </button>
        </div>

        <svg
          ref={svgRef}
          viewBox="0 0 520 340"
          className="fb-svg"
          role="img"
          aria-label="Interactive five-bar leg linkage diagram. Drag the wheel axle to explore leg angles and workspace limits."
          onPointerDown={(e) => {
            draggingRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            updateFromPointer(e);
          }}
          onPointerMove={(e) => {
            if (draggingRef.current) updateFromPointer(e);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
        >
          {/* Reachable workspace envelope */}
          {workspaceDots.map(([px, pz], idx) => (
            <circle key={idx} cx={sx(px)} cy={sy(pz)} r={2} fill="#e8e4dc" />
          ))}

          {/* Target crouch band highlight (85-95 mm at x=0) */}
          <rect
            x={sx(-3)}
            y={sy(85)}
            width={6 * SC}
            height={10 * SC}
            fill="none"
            stroke="#2f7d4f"
            strokeWidth={1}
            strokeDasharray="3 2"
            opacity={0.7}
          />

          {/* Vertical centerline & hip baseline */}
          <line x1={sx(0)} y1={16} x2={sx(0)} y2={332} stroke="#ebe8e2" strokeWidth={1} />
          <line x1={80} y1={sy(0)} x2={440} y2={sy(0)} stroke="#ebe8e2" strokeWidth={1} />

          {/* Simplified torso box above hips */}
          <rect
            x={sx(-72)}
            y={sy(-54)}
            width={144 * SC}
            height={68 * SC}
            rx={14}
            fill="#faf8f5"
            stroke="#3b3632"
            strokeWidth={1.4}
          />
          <text x={sx(0)} y={sy(-28)} textAnchor="middle" className="lx-axis">
            Torso · Hip spacing 50 mm · L1 = 60 mm · L2 = 100 mm
          </text>

          {/* Ground line under wheel */}
          <line
            x1={60}
            y1={sy(sol.axle[1] + WHEEL_R)}
            x2={460}
            y2={sy(sol.axle[1] + WHEEL_R)}
            stroke="#c9c4bd"
            strokeWidth={1}
            strokeDasharray="4 4"
          />

          {/* Lower links L2 (100 mm) */}
          <line
            x1={sx(sol.kneeF[0])}
            y1={sy(sol.kneeF[1])}
            x2={sx(sol.axle[0])}
            y2={sy(sol.axle[1])}
            stroke={!sol.reachable || sol.nearSingularity ? "#d0592a" : "#3b3632"}
            strokeWidth={6}
            strokeLinecap="round"
          />
          <line
            x1={sx(sol.kneeR[0])}
            y1={sy(sol.kneeR[1])}
            x2={sx(sol.axle[0])}
            y2={sy(sol.axle[1])}
            stroke={!sol.reachable || sol.nearSingularity ? "#d0592a" : "#3b3632"}
            strokeWidth={6}
            strokeLinecap="round"
          />

          {/* Upper links L1 (60 mm) */}
          <line
            x1={sx(HIP_DX)}
            y1={sy(0)}
            x2={sx(sol.kneeF[0])}
            y2={sy(sol.kneeF[1])}
            stroke="#2266bb"
            strokeWidth={7}
            strokeLinecap="round"
          />
          <line
            x1={sx(-HIP_DX)}
            y1={sy(0)}
            x2={sx(sol.kneeR[0])}
            y2={sy(sol.kneeR[1])}
            stroke="#d0592a"
            strokeWidth={7}
            strokeLinecap="round"
          />

          {/* Hip & Knee pivots */}
          <circle cx={sx(HIP_DX)} cy={sy(0)} r={6} fill="#fff" stroke="#2266bb" strokeWidth={2} />
          <circle cx={sx(-HIP_DX)} cy={sy(0)} r={6} fill="#fff" stroke="#d0592a" strokeWidth={2} />
          <circle cx={sx(sol.kneeF[0])} cy={sy(sol.kneeF[1])} r={4.5} fill="#fff" stroke="#3b3632" strokeWidth={1.8} />
          <circle cx={sx(sol.kneeR[0])} cy={sy(sol.kneeR[1])} r={4.5} fill="#fff" stroke="#3b3632" strokeWidth={1.8} />

          {/* Wheel + draggable axle handle */}
          <circle
            cx={sx(sol.axle[0])}
            cy={sy(sol.axle[1])}
            r={WHEEL_R * SC}
            fill="rgba(59,54,50,0.06)"
            stroke="#3b3632"
            strokeWidth={2}
          />
          <circle
            cx={sx(sol.axle[0])}
            cy={sy(sol.axle[1])}
            r={9}
            fill="#d0592a"
            stroke="#fff"
            strokeWidth={2}
            style={{ cursor: "grab" }}
          />
          <text x={sx(sol.axle[0]) + 14} y={sy(sol.axle[1]) + 4} className="lx-axis">
            Drag axle ({sol.axle[0].toFixed(0)}, {sol.axle[1].toFixed(0)}) mm
          </text>
        </svg>

        <div className="lx-sliders">
          <label className="lx-slider is-active">
            <span>Height h</span>
            <input
              type="range"
              min={65}
              max={152}
              step={1}
              value={targetZ}
              onChange={(e) => setTargetZ(Number(e.target.value))}
            />
            <output>{targetZ} mm</output>
          </label>
          <label className="lx-slider">
            <span>Axle fore/aft</span>
            <input
              type="range"
              min={-45}
              max={45}
              step={1}
              value={targetX}
              onChange={(e) => {
                setBalOffset(0);
                setTargetX(Number(e.target.value));
              }}
            />
            <output>{targetX >= 0 ? `+${targetX}` : targetX} mm</output>
          </label>
          <label className="lx-slider">
            <span>RL hip offset</span>
            <input
              type="range"
              min={-0.35}
              max={0.35}
              step={0.01}
              value={balOffset}
              onChange={(e) => setBalOffset(Number(e.target.value))}
            />
            <output>{balOffset >= 0 ? `+${balOffset.toFixed(2)}` : balOffset.toFixed(2)} rad</output>
          </label>
        </div>

        <div className="rr-stats-grid">
          <div className="rr-stat">
            <span>Front hip</span>
            <b>{deg(sol.thetaF).toFixed(1)}°</b>
          </div>
          <div className="rr-stat">
            <span>Rear hip</span>
            <b>{deg(sol.thetaR).toFixed(1)}°</b>
          </div>
          <div className="rr-stat">
            <span>Leverage angle</span>
            <b className={sol.transDeg < 35 ? "is-warn" : ""}>{sol.transDeg.toFixed(1)}°</b>
          </div>
          <div className="rr-stat">
            <span>Hip holding</span>
            <b className={Math.max(sol.torqueF, sol.torqueR) > STALL_TORQUE ? "is-warn" : ""}>
              {Math.max(sol.torqueF, sol.torqueR).toFixed(2)} N·m
            </b>
          </div>
          <div className="rr-stat">
            <span>Linkage state</span>
            <b className={!sol.reachable || sol.nearSingularity ? "is-warn" : ""}>{statusText}</b>
          </div>
        </div>

        <div className={`acad-challenge ${challengeDone ? "is-done" : ""}`}>
          <span className="acad-ch-tag">{challengeDone ? "Passed ✓" : "Lab challenge"}</span>
          <span>
            Crouch to <b>85–95 mm</b> with axle centered (|x| ≤ 3 mm) and strong mechanical leverage (μ ≥ 45°).
          </span>
        </div>
      </div>

      <figcaption className="lx-caption">
        <b>Live five-bar solver.</b> Drag the orange axle in the canvas or sweep sliders above. Straightening the knees
        past 150 mm shrinks knee leverage toward singularity; adding equal RL hip offsets rocks the axle forward and
        back without changing leg height.
      </figcaption>
    </figure>
  );
}
