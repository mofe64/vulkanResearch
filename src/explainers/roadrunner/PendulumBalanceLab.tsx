import { useEffect, useMemo, useRef, useState } from "react";
import { markChallengeComplete, PROGRESS_EVENT, readAcademyProgress } from "../../lib/academy";
import "../kit/kit.css";
import "./roadrunner-lab.css";

type TabMode = "hand" | "pd" | "rewards";

// Planar inverted pendulum on a powered wheel (matching Road Runner Mini's mass scale)
const MC = 0.25; // wheel + axle effective translational mass (kg)
const MP = 1.5;  // torso + battery mass (kg)
const LP = 0.14; // CoM height above axle (m)
const IP = 0.012; // torso pitch inertia about CoM
const G = 9.81;
const R_W = 0.035;
const MAX_U = 1.85;
const FALL_RAD = (42 * Math.PI) / 180;

interface State4 {
  x: number;
  v: number;
  th: number;
  w: number;
}

function deriv(s: State4, u: number): State4 {
  const sinT = Math.sin(s.th);
  const cosT = Math.cos(s.th);
  const a11 = MC + MP;
  const a12 = MP * LP * cosT;
  const a21 = MP * LP * cosT;
  const a22 = IP + MP * LP * LP;

  const force = u / R_W - 0.18 * s.v;
  const b1 = force + MP * LP * sinT * s.w * s.w;
  const b2 = MP * G * LP * sinT - u - 0.06 * s.w;
  const det = a11 * a22 - a12 * a21;
  const xdd = (b1 * a22 - b2 * a12) / det;
  const thdd = (a11 * b2 - a21 * b1) / det;
  return { x: s.v, v: xdd, th: s.w, w: thdd };
}

function rk4Step(s: State4, u: number, dt: number): State4 {
  const k1 = deriv(s, u);
  const s2 = { x: s.x + 0.5 * dt * k1.x, v: s.v + 0.5 * dt * k1.v, th: s.th + 0.5 * dt * k1.th, w: s.w + 0.5 * dt * k1.w };
  const k2 = deriv(s2, u);
  const s3 = { x: s.x + 0.5 * dt * k2.x, v: s.v + 0.5 * dt * k2.v, th: s.th + 0.5 * dt * k2.th, w: s.w + 0.5 * dt * k2.w };
  const k3 = deriv(s3, u);
  const s4 = { x: s.x + dt * k3.x, v: s.v + dt * k3.v, th: s.th + dt * k3.th, w: s.w + dt * k3.w };
  const k4 = deriv(s4, u);
  return {
    x: s.x + (dt / 6) * (k1.x + 2 * k2.x + 2 * k3.x + k4.x),
    v: s.v + (dt / 6) * (k1.v + 2 * k2.v + 2 * k3.v + k4.v),
    th: s.th + (dt / 6) * (k1.th + 2 * k2.th + 2 * k3.th + k4.th),
    w: s.w + (dt / 6) * (k1.w + 2 * k2.w + 2 * k3.w + k4.w),
  };
}

export default function PendulumBalanceLab() {
  const [tab, setTab] = useState<TabMode>("hand");
  const [kp, setKp] = useState(14);
  const [kd, setKd] = useState(2.2);
  const [deadband, setDeadband] = useState(0.04);
  const [handDir, setHandDir] = useState<-1 | 0 | 1>(0);
  const [fallen, setFallen] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [bestSec, setBestSec] = useState(0);
  const [renderState, setRenderState] = useState<State4>({ x: 0, v: 0, th: 0.045, w: 0 });
  const [challengeDone, setChallengeDone] = useState(false);

  // Reward-shaping interactive state
  const [rAlive, setRAlive] = useState(true);
  const [rVel, setRVel] = useState(true);
  const [rFlatHold, setRFlatHold] = useState(false);
  const [rWobbleClip, setRWobbleClip] = useState(false);

  const stateRef = useRef<State4>({ x: 0, v: 0, th: 0.045, w: 0 });
  const timeRef = useRef(0);
  const fallenRef = useRef(false);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const kpRef = useRef(kp);
  kpRef.current = kp;
  const kdRef = useRef(kd);
  kdRef.current = kd;
  const dbRef = useRef(deadband);
  dbRef.current = deadband;
  const handRef = useRef(handDir);
  handRef.current = handDir;

  // Challenge tracking after pressing Shove! in PD mode
  const shoveTimerRef = useRef<{ active: boolean; t0: number; peakDeg: number }>({
    active: false,
    t0: 0,
    peakDeg: 0,
  });

  useEffect(() => {
    const sync = () => {
      setChallengeDone(readAcademyProgress().completedChallenges.includes("pendulum-survive"));
    };
    sync();
    window.addEventListener(PROGRESS_EVENT, sync);
    return () => window.removeEventListener(PROGRESS_EVENT, sync);
  }, []);

  const resetSim = (leanRad = 0.045) => {
    const init = { x: 0, v: 0, th: leanRad, w: 0 };
    stateRef.current = init;
    timeRef.current = 0;
    fallenRef.current = false;
    shoveTimerRef.current.active = false;
    setFallen(false);
    setElapsed(0);
    setRenderState(init);
  };

  useEffect(() => {
    if (tab === "rewards") return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dtFrame = Math.min(0.04, (now - last) / 1000);
      last = now;
      if (!fallenRef.current) {
        const subDt = 0.004;
        const steps = Math.max(1, Math.round(dtFrame / subDt));
        const h = dtFrame / steps;
        let s = stateRef.current;
        for (let i = 0; i < steps; i++) {
          let cmdNorm = 0;
          if (tabRef.current === "hand") {
            cmdNorm = handRef.current * 0.65;
          } else {
            const raw = (kpRef.current * s.th + kdRef.current * s.w + 0.55 * s.v + 0.45 * s.x) / MAX_U;
            const clipped = Math.max(-1, Math.min(1, raw));
            const db = dbRef.current;
            cmdNorm = Math.abs(clipped) <= db ? 0 : clipped - Math.sign(clipped) * db;
          }
          const u = cmdNorm * MAX_U;
          s = rk4Step(s, u, h);
          // Wrap visually within track bounds without breaking local continuity
          if (s.x > 0.65) { s.x = 0.65; s.v = Math.min(0, s.v); }
          if (s.x < -0.65) { s.x = -0.65; s.v = Math.max(0, s.v); }
          if (Math.abs(s.th) > FALL_RAD) {
            fallenRef.current = true;
            setFallen(true);
            shoveTimerRef.current.active = false;
            break;
          }
        }
        stateRef.current = s;
        timeRef.current += dtFrame;
        setBestSec((b) => Math.max(b, timeRef.current));
        setElapsed(timeRef.current);
        setRenderState({ ...s });

        if (shoveTimerRef.current.active && !fallenRef.current) {
          const degNow = Math.abs((s.th * 180) / Math.PI);
          shoveTimerRef.current.peakDeg = Math.max(shoveTimerRef.current.peakDeg, degNow);
          if (timeRef.current - shoveTimerRef.current.t0 >= 4.0) {
            shoveTimerRef.current.active = false;
            if (shoveTimerRef.current.peakDeg < 14 && dbRef.current >= 0.03) {
              markChallengeComplete("pendulum-survive");
              setChallengeDone(true);
            }
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [tab]);

  const handleShove = () => {
    if (fallenRef.current) resetSim(0.01);
    stateRef.current = { ...stateRef.current, w: stateRef.current.w + 1.15 };
    if (tab === "pd" && deadband >= 0.03) {
      shoveTimerRef.current = { active: true, t0: timeRef.current, peakDeg: 0 };
    }
  };

  // Diagnosed policy profile for the "Reward shaping" tab
  const rewardDiag = useMemo(() => {
    if (!rAlive) {
      return {
        tag: "Instant collapse",
        badge: "Fails",
        summary: "Without survival reward, early random exploration discovers that tipping immediately stops future penalty accumulation.",
        holdCm: 0,
        rock: 0,
        trace: "falls",
      };
    }
    if (!rVel) {
      return {
        tag: "Stands still only",
        badge: "Bug",
        summary: "Stays upright at 0 m/s, but treats every forward command as unwanted drift and tips or resists driving.",
        holdCm: 1.5,
        rock: 0.06,
        trace: "drift",
      };
    }
    if (!rFlatHold) {
      return {
        tag: "Matches drive_026 · Deadband hunt",
        badge: "Bug",
        summary: "Strict 0.000 m hold penalty fights the 0.04 wheel deadband: motors snap + and -, rocking ±5 cm endlessly at stand-still.",
        holdCm: 5.2,
        rock: 0.24,
        trace: "hunt",
      };
    }
    if (!rWobbleClip) {
      return {
        tag: "Matches drive_023 · Low-frequency rock",
        badge: "Checkpoint",
        summary: "Flat-zone stops the deadband hunt, yet unclipped wobble lets 2.5–5 Hz body pitching pass as an acceptable gait.",
        holdCm: 1.8,
        rock: 0.14,
        trace: "wobble",
      };
    }
    return {
      tag: "Matches drive_039 · Graduated",
      badge: "Fixed",
      summary: "2 cm flat-zone ignores motor deadband noise while clipped pitch-rate penalty forces smooth standing under ±1.5 cm hold drift.",
      holdCm: 1.1,
      rock: 0.028,
      trace: "clean",
    };
  }, [rAlive, rVel, rFlatHold, rWobbleClip]);

  const axlePxX = 240 + renderState.x * 240;
  const axlePxY = 186;
  const topPxX = axlePxX + 115 * Math.sin(renderState.th);
  const topPxY = axlePxY - 115 * Math.cos(renderState.th);

  return (
    <figure
      className="lx"
      tabIndex={0}
      onKeyDown={(e) => {
        if (tab !== "hand") return;
        if (e.key === "ArrowLeft" || e.key === "a") { e.preventDefault(); setHandDir(-1); }
        if (e.key === "ArrowRight" || e.key === "d") { e.preventDefault(); setHandDir(1); }
      }}
      onKeyUp={(e) => {
        if (tab !== "hand") return;
        if (["ArrowLeft", "ArrowRight", "a", "d"].includes(e.key)) setHandDir(0);
      }}
    >
      <div className="lx-body">
        <div className="lx-row" role="tablist" aria-label="Balance sandbox mode">
          <button
            type="button"
            className="lx-btn"
            aria-pressed={tab === "hand"}
            onClick={() => { setTab("hand"); resetSim(0.035); }}
          >
            1. Try by hand
          </button>
          <button
            type="button"
            className="lx-btn"
            aria-pressed={tab === "pd"}
            onClick={() => { setTab("pd"); resetSim(0.05); }}
          >
            2. PD controller + deadband
          </button>
          <button
            type="button"
            className="lx-btn"
            aria-pressed={tab === "rewards"}
            onClick={() => setTab("rewards")}
          >
            3. RL reward shaping
          </button>
        </div>

        {tab !== "rewards" ? (
          <>
            <svg viewBox="0 0 480 232" className="fb-svg" role="img" aria-label="2D inverted pendulum balance simulator">
              <line x1={24} y1={210} x2={456} y2={210} stroke="#d9d6cf" strokeWidth={1.5} />
              <line x1={240} y1={204} x2={240} y2={216} stroke="#999" strokeWidth={1} />
              <line x1={axlePxX} y1={axlePxY} x2={topPxX} y2={topPxY} stroke={fallen ? "#d0592a" : "#3b3632"} strokeWidth={9} strokeLinecap="round" />
              <circle cx={topPxX} cy={topPxY} r={14} fill={fallen ? "#fdf0e9" : "#faf8f5"} stroke={fallen ? "#d0592a" : "#3b3632"} strokeWidth={2} />
              <circle cx={axlePxX} cy={axlePxY} r={24} fill="rgba(59,54,50,0.08)" stroke="#3b3632" strokeWidth={2.5} />
              <circle cx={axlePxX} cy={axlePxY} r={5} fill="#d0592a" />
              <text x={16} y={24} className="lx-axis">
                Pitch: {((renderState.th * 180) / Math.PI).toFixed(1)}° · Time upright: {elapsed.toFixed(1)} s · Best: {bestSec.toFixed(1)} s
              </text>
              {fallen && (
                <text x={240} y={70} textAnchor="middle" fill="#d0592a" style={{ font: "14px Georgia, serif" }}>
                  Tipped past 42° — press Reset to try again
                </text>
              )}
            </svg>

            {tab === "hand" ? (
              <div className="lx-row">
                <button
                  type="button"
                  className="lx-btn"
                  onPointerDown={() => setHandDir(-1)}
                  onPointerUp={() => setHandDir(0)}
                  onPointerLeave={() => setHandDir(0)}
                >
                  ← Drive Left (A)
                </button>
                <button
                  type="button"
                  className="lx-btn"
                  onPointerDown={() => setHandDir(1)}
                  onPointerUp={() => setHandDir(0)}
                  onPointerLeave={() => setHandDir(0)}
                >
                  Drive Right (D) →
                </button>
                <button type="button" className="lx-btn" onClick={() => resetSim(0.035)}>
                  Reset
                </button>
              </div>
            ) : (
              <>
                <div className="lx-sliders">
                  <label className="lx-slider is-active">
                    <span>Lean gain Kp</span>
                    <input type="range" min={0} max={28} step={1} value={kp} onChange={(e) => setKp(Number(e.target.value))} />
                    <output>{kp}</output>
                  </label>
                  <label className="lx-slider">
                    <span>Damping Kd</span>
                    <input type="range" min={0} max={6} step={0.2} value={kd} onChange={(e) => setKd(Number(e.target.value))} />
                    <output>{kd.toFixed(1)}</output>
                  </label>
                  <label className="lx-slider">
                    <span>Deadband</span>
                    <input type="range" min={0} max={0.05} step={0.005} value={deadband} onChange={(e) => setDeadband(Number(e.target.value))} />
                    <output>{deadband.toFixed(3)}</output>
                  </label>
                </div>
                <div className="lx-row">
                  <button type="button" className="lx-btn is-primary" onClick={handleShove}>
                    Shove!
                  </button>
                  <button type="button" className="lx-btn" onClick={() => resetSim(0.05)}>
                    Reset
                  </button>
                </div>
              </>
            )}

            <div className={`acad-challenge ${challengeDone ? "is-done" : ""}`}>
              <span className="acad-ch-tag">{challengeDone ? "Passed ✓" : "Lab challenge"}</span>
              <span>
                In <b>PD controller</b> mode with deadband ≥ 0.03, press <b>Shove!</b> and keep the pendulum upright for{" "}
                4.0 s below 14° peak tilt.
              </span>
            </div>
          </>
        ) : (
          <div className="rw-panel">
            <div className="rw-toggles">
              <label className="lx-switch">
                <input type="checkbox" checked={rAlive} onChange={(e) => setRAlive(e.target.checked)} />
                Survival bonus (+alive / step)
              </label>
              <label className="lx-switch">
                <input type="checkbox" checked={rVel} onChange={(e) => setRVel(e.target.checked)} />
                Commanded speed tracking
              </label>
              <label className="lx-switch">
                <input type="checkbox" checked={rFlatHold} onChange={(e) => setRFlatHold(e.target.checked)} />
                2 cm hold flat-zone (stop deadband fight)
              </label>
              <label className="lx-switch">
                <input type="checkbox" checked={rWobbleClip} onChange={(e) => setRWobbleClip(e.target.checked)} />
                Clipped pitch-rate wobble penalty
              </label>
            </div>

            <div className="lx-card">
              <b>
                {rewardDiag.tag}{" "}
                <span className={`rr-badge ${rewardDiag.badge === "Fixed" ? "is-fixed" : "is-bug"}`}>{rewardDiag.badge}</span>
              </b>
              <p style={{ margin: "6px 0 0" }}>{rewardDiag.summary}</p>
            </div>

            <div className="rr-stats-grid">
              <div className="rr-stat">
                <span>Hold drift</span>
                <b className={rewardDiag.holdCm > 2.5 ? "is-warn" : ""}>±{rewardDiag.holdCm.toFixed(1)} cm</b>
              </div>
              <div className="rr-stat">
                <span>2.5–5 Hz rock</span>
                <b className={rewardDiag.rock > 0.1 ? "is-warn" : ""}>{rewardDiag.rock.toFixed(3)} rad/s</b>
              </div>
            </div>
          </div>
        )}
      </div>

      <figcaption className="lx-caption">
        <b>From manual reflexes to RL rewards.</b> Try balancing the stick yourself first to feel how fast it falls,
        watch real motor deadband make a linear PD controller hunt back and forth, then toggle the exact reward fixes
        that carried <code>drive_026</code> to <code>drive_039</code>.
      </figcaption>
    </figure>
  );
}
