import { useCallback, useEffect, useRef, useState } from "react";
import { markChallengeComplete, PROGRESS_EVENT, readAcademyProgress } from "../../lib/academy";
import CurvePlot from "../kit/CurvePlot";
import "../kit/kit.css";
import "./roadrunner-lab.css";
import type { BrainCatalogEntry, BrainJson } from "./brain";
import { hasWebGL, createRoadRunnerView, type RoadRunnerView } from "./roadrunner3d";
import { DEFAULT_SIM_PARAMS, defaultParamsForBrain, RoadRunnerSim, type SimParams, type TelemetrySample } from "./sim";

export type BrainId = "drive_039" | "drive_026" | "drive_023" | "drive_031";
export type PresetId = "normal" | "deadband" | "creep" | "stress" | "hard-plant" | "frozen-hips";

interface Props {
  mode?: "full" | "preset";
  initialBrain?: BrainId;
  initialPreset?: PresetId;
  compact?: boolean;
  caption?: string;
  showInspector?: boolean;
  showFaults?: boolean;
  challenge?: "shove-recover" | "lag-diagnose";
}

const PRESETS: Record<
  PresetId,
  { label: string; brain: BrainId; params: SimParams; note: string }
> = {
  normal: {
    label: "Nominal",
    brain: "drive_039",
    params: defaultParamsForBrain("drive_039"),
    note: "Nominal drive_039 robot: 10 ms command delay, 0.04 wheel deadband, 20 Nm/rad hip flex, 11.1 V.",
  },
  deadband: {
    label: "Deadband hunt",
    brain: "drive_026",
    params: defaultParamsForBrain("drive_026"),
    note: "Stand still (0 m/s): drive_026 tries to hold 0.000 m and hunts +/-5 cm across the 0.04 wheel deadband.",
  },
  creep: {
    label: "Slow creep",
    brain: "drive_023",
    params: defaultParamsForBrain("drive_023"),
    note: "Early checkpoint before hold-odometer and wobble penalties were tuned.",
  },
  stress: {
    label: "[STRESS] 40 ms lag",
    brain: "drive_039",
    params: { ...DEFAULT_SIM_PARAMS, actDelayMs: 40, wheelDeadband: 0.02, batteryVolts: 12.6 },
    note: "Report card [STRESS] line: 40 ms command delay + full 12.6 V battery + 0.02 deadband.",
  },
  "hard-plant": {
    label: "[HARD PLANT] Soft hips",
    brain: "drive_039",
    params: { ...defaultParamsForBrain("drive_039"), hipSpringK: 10 },
    note: "Report card [HARD PLANT] line: softest hip flex (10 Nm/rad) that triggers 9-13 Hz buzz on weaker brains.",
  },
  "frozen-hips": {
    label: "[FROZEN HIPS]",
    brain: "drive_039",
    params: { ...defaultParamsForBrain("drive_039"), freezeHips: true },
    note: "Report card [FROZEN HIPS] line: hips locked at 120 mm, balancing purely on wheels.",
  },
};

const FALLBACK_CATALOG: BrainCatalogEntry[] = [
  { id: "drive_039", label: "drive_039 · Graduated", badge: "Fixed", summary: PRESETS.normal.note },
  { id: "drive_026", label: "drive_026 · Deadband Hunt", badge: "Bug", summary: PRESETS.deadband.note },
  { id: "drive_023", label: "drive_023 · Slow Creep", badge: "Bug", summary: PRESETS.creep.note },
  { id: "drive_031", label: "drive_031 · Pre-Timing Fix", badge: "Checkpoint", summary: "Trained before two-tap hip-velocity timing and stepped command stairs." },
];

// Shared fetch caches across multiple RoadRunnerLab instances on the same page
let xmlCache: Promise<string> | null = null;
let catalogCache: Promise<BrainCatalogEntry[]> | null = null;
const brainCache = new Map<string, Promise<BrainJson>>();

function fetchXml(): Promise<string> {
  return (xmlCache ??= fetch("/sim/roadrunner/roadrunner-physics.xml").then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status} loading physics XML`);
    return r.text();
  }));
}

function fetchCatalog(): Promise<BrainCatalogEntry[]> {
  return (catalogCache ??= fetch("/sim/roadrunner/brains/index.json")
    .then((r) => (r.ok ? r.json() : FALLBACK_CATALOG))
    .catch(() => FALLBACK_CATALOG));
}

function fetchBrain(id: string): Promise<BrainJson> {
  let p = brainCache.get(id);
  if (!p) {
    p = fetch(`/sim/roadrunner/brains/${id}.json`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status} loading brain ${id}`);
      return r.json();
    });
    brainCache.set(id, p);
  }
  return p;
}

const WINDOW_SEC = 5;

export default function RoadRunnerLab({
  mode = "full",
  initialBrain,
  initialPreset = "normal",
  compact = false,
  caption,
  showInspector = false,
  showFaults = false,
  challenge,
}: Props) {
  const startPreset = PRESETS[initialPreset] ?? PRESETS.normal;
  const startBrain = initialBrain ?? startPreset.brain;
  const startParams = initialPreset !== "normal" ? startPreset.params : defaultParamsForBrain(startBrain);

  const rootRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const simRef = useRef<RoadRunnerSim | null>(null);
  const viewRef = useRef<RoadRunnerView | null>(null);

  const [inView, setInView] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<BrainCatalogEntry[]>(FALLBACK_CATALOG);
  const [brainId, setBrainId] = useState<BrainId>(startBrain);
  const [params, setParams] = useState<SimParams>(startParams);
  const [playing, setPlaying] = useState(true);
  const [camera, setCamera] = useState<"three-quarter" | "side">("three-quarter");
  const [heightMm, setHeightMm] = useState(120);
  const [driveInput, setDriveInput] = useState({ fwd: 0, rev: 0, left: 0, right: 0 });
  const [shoveDir, setShoveDir] = useState<1 | -1>(1);
  const [challengeDone, setChallengeDone] = useState(false);

  const [telemetry, setTelemetry] = useState<TelemetrySample | null>(null);
  const historyRef = useRef<TelemetrySample[]>([]);
  const [plotRows, setPlotRows] = useState<TelemetrySample[]>([]);
  const shoveMonitorRef = useRef<{ active: boolean; t0: number; maxAbsPitch: number }>({
    active: false,
    t0: 0,
    maxAbsPitch: 0,
  });

  useEffect(() => {
    if (!challenge) return;
    const sync = () => {
      setChallengeDone(readAcademyProgress().completedChallenges.includes(challenge));
    };
    sync();
    window.addEventListener(PROGRESS_EVENT, sync);
    return () => window.removeEventListener(PROGRESS_EVENT, sync);
  }, [challenge]);

  const driveRef = useRef(driveInput);
  driveRef.current = driveInput;
  const heightRef = useRef(heightMm);
  heightRef.current = heightMm;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const visibleRef = useRef(false);

  // Lazy-mount when scrolled near the viewport
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.some((e) => e.isIntersecting);
        visibleRef.current = vis;
        if (vis) setInView(true);
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Initialize MuJoCo-WASM + 3D Ink View once visible
  useEffect(() => {
    if (!inView || !stageRef.current) return;
    if (!hasWebGL()) {
      setStatus("error");
      setErrorMsg("WebGL2 is required for the live 3D physics view.");
      return;
    }

    let cancelled = false;
    setStatus("loading");

    Promise.all([fetchXml(), fetchBrain(brainId), fetchCatalog(), createRoadRunnerView(stageRef.current)])
      .then(async ([xml, brainJson, cat, view]) => {
        if (cancelled) {
          view.dispose();
          return;
        }
        setCatalog(cat);
        const sim = await RoadRunnerSim.create(xml, brainJson, params);
        if (cancelled) {
          sim.dispose();
          view.dispose();
          return;
        }
        simRef.current = sim;
        viewRef.current = view;
        view.setCameraPreset(camera);

        const initial = sim.reset();
        view.update(initial.bodies, false);
        historyRef.current = [initial.telemetry];
        setTelemetry(initial.telemetry);
        setPlotRows([initial.telemetry]);
        setStatus("ready");
      })
      .catch((err) => {
        if (!cancelled) {
          setStatus("error");
          setErrorMsg((err as Error)?.message ?? "Failed to initialize simulator.");
        }
      });

    return () => {
      cancelled = true;
      simRef.current?.dispose();
      simRef.current = null;
      viewRef.current?.dispose();
      viewRef.current = null;
    };
    // Run once on first visibility
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView]);

  // 50 Hz fixed-timestep simulation loop
  useEffect(() => {
    if (status !== "ready") return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let uiTick = 0;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.06, Math.max(0, (now - last) / 1000));
      last = now;

      const sim = simRef.current;
      const view = viewRef.current;
      if (!sim || !view || !playingRef.current || !visibleRef.current) return;

      const d = driveRef.current;
      const speed = d.fwd ? 0.15 : d.rev ? -0.10 : 0;
      const turn = d.left ? 1.0 : d.right ? -1.0 : 0;
      sim.setGoalCommand(speed, turn, heightRef.current / 1000);

      acc += dt;
      let snap = null;
      let steps = 0;
      while (acc >= 0.02 && steps < 4) {
        acc -= 0.02;
        snap = sim.step50Hz();
        historyRef.current.push(snap.telemetry);
        if (historyRef.current.length > WINDOW_SEC * 50) historyRef.current.shift();
        steps++;
      }

      if (snap) {
        view.update(snap.bodies, snap.telemetry.shoving, shoveDir);
        uiTick += steps;
        if (uiTick >= 3 || snap.telemetry.fallen || snap.telemetry.shoving) {
          uiTick = 0;
          setTelemetry(snap.telemetry);
          setPlotRows([...historyRef.current]);
        }
      }
    };

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [status, shoveDir]);

  const switchBrain = useCallback(async (nextId: BrainId, overrideParams?: SimParams) => {
    setBrainId(nextId);
    const nextParams = overrideParams ?? defaultParamsForBrain(nextId);
    setParams(nextParams);
    const sim = simRef.current;
    if (!sim) return;
    sim.setParams(nextParams);
    const json = await fetchBrain(nextId);
    sim.setBrain(json, true);
    const snap = sim.reset();
    viewRef.current?.update(snap.bodies, false);
    historyRef.current = [snap.telemetry];
    setTelemetry(snap.telemetry);
    setPlotRows([snap.telemetry]);
    setPlaying(true);
  }, []);

  const updateParams = useCallback((patch: Partial<SimParams>) => {
    setParams((prev) => {
      const next = { ...prev, ...patch };
      simRef.current?.setParams(next);
      return next;
    });
  }, []);

  const applyPreset = useCallback(
    async (pid: PresetId) => {
      const p = PRESETS[pid];
      if (p.brain !== brainId) {
        await switchBrain(p.brain, { ...p.params });
      } else {
        setParams({ ...p.params });
        simRef.current?.setParams(p.params);
        if (simRef.current) {
          const snap = simRef.current.reset();
          viewRef.current?.update(snap.bodies, false);
          historyRef.current = [snap.telemetry];
          setTelemetry(snap.telemetry);
          setPlotRows([snap.telemetry]);
        }
      }
      setPlaying(true);
    },
    [brainId, switchBrain],
  );

  const handleReset = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    const snap = sim.reset();
    viewRef.current?.update(snap.bodies, false);
    historyRef.current = [snap.telemetry];
    setTelemetry(snap.telemetry);
    setPlotRows([snap.telemetry]);
    setPlaying(true);
  }, []);

  const handleShove = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    const nextDir: 1 | -1 = shoveDir === 1 ? -1 : 1;
    setShoveDir(nextDir);
    sim.shove(0.2, nextDir);
    if (challenge === "shove-recover" && telemetry) {
      shoveMonitorRef.current = { active: true, t0: telemetry.t, maxAbsPitch: Math.abs(telemetry.pitchDeg) };
    }
    setPlaying(true);
  }, [shoveDir, challenge, telemetry]);

  const handleCamera = useCallback((preset: "three-quarter" | "side") => {
    setCamera(preset);
    viewRef.current?.setCameraPreset(preset);
  }, []);

  // Keyboard WASD / Arrows ONLY while this widget is focused
  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) {
      e.preventDefault();
      setDriveInput((d) => ({
        fwd: k === "w" || k === "arrowup" ? 1 : d.fwd,
        rev: k === "s" || k === "arrowdown" ? 1 : d.rev,
        left: k === "a" || k === "arrowleft" ? 1 : d.left,
        right: k === "d" || k === "arrowright" ? 1 : d.right,
      }));
    } else if (k === " ") {
      e.preventDefault();
      handleShove();
    } else if (k === "r") {
      handleReset();
    }
  };
  const onKeyUp = (e: React.KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) {
      setDriveInput((d) => ({
        fwd: k === "w" || k === "arrowup" ? 0 : d.fwd,
        rev: k === "s" || k === "arrowdown" ? 0 : d.rev,
        left: k === "a" || k === "arrowleft" ? 0 : d.left,
        right: k === "d" || k === "arrowright" ? 0 : d.right,
      }));
    }
  };

  const holdProps = (dir: keyof typeof driveInput) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDriveInput((d) => ({ ...d, [dir]: 1 }));
    },
    onPointerUp: () => setDriveInput((d) => ({ ...d, [dir]: 0 })),
    onPointerCancel: () => setDriveInput((d) => ({ ...d, [dir]: 0 })),
  });

  // Evaluate live challenge conditions on telemetry ticks
  useEffect(() => {
    if (!challenge || challengeDone || !telemetry) return;
    if (challenge === "shove-recover") {
      const m = shoveMonitorRef.current;
      if (!m.active) return;
      if (telemetry.fallen) {
        m.active = false;
        return;
      }
      m.maxAbsPitch = Math.max(m.maxAbsPitch, Math.abs(telemetry.pitchDeg));
      if (telemetry.t - m.t0 >= 3.0 && m.maxAbsPitch < 15 && brainId === "drive_039") {
        m.active = false;
        markChallengeComplete("shove-recover");
        setChallengeDone(true);
      }
    } else if (challenge === "lag-diagnose") {
      const faultInjected = params.actDelayMs >= 24 || params.hipSpringK <= 12 || Math.abs(params.comShiftMm ?? 0) >= 8 || (params.gyroNoise ?? 0) >= 0.1;
      if (faultInjected && (telemetry.rockRms >= 0.07 || telemetry.buzzRms >= 0.05 || telemetry.fallen)) {
        markChallengeComplete("lag-diagnose");
        setChallengeDone(true);
      }
    }
  }, [challenge, challengeDone, telemetry, brainId, params]);

  const activeBrainInfo = catalog.find((b) => b.id === brainId) ?? FALLBACK_CATALOG[0];
  const t0 = plotRows[0]?.t ?? 0;
  const dur = Math.max(WINDOW_SEC, (plotRows[plotRows.length - 1]?.t ?? 0) - t0);
  const pitchSeries = [
    { label: "Body pitch", points: plotRows.map((s) => [s.t - t0, s.pitchDeg] as [number, number]), tone: "ink" as const },
  ];
  const speedSeries = [
    { label: "Actual m/s", points: plotRows.map((s) => [s.t - t0, s.forwardSpeed] as [number, number]), tone: "ink" as const },
    { label: "Command", points: plotRows.map((s) => [s.t - t0, s.cmdSpeed] as [number, number]), tone: "heat" as const, dashed: true },
  ];

  return (
    <figure
      ref={rootRef}
      className="lx rr-lab"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      aria-label="Road Runner Mini live MuJoCo physics simulator"
    >
      <div className="lx-robot rr-stage" ref={stageRef}>
        {status !== "ready" && (
          <img className="lx-robot-poster" src="/art/roadrunner-mini-v1-poster.png" alt="Road Runner Mini 3D poster" />
        )}
        {status === "loading" && <div className="rr-loading">Loading MuJoCo physics &amp; policy weights…</div>}
        {status === "error" && <div className="rr-loading">{errorMsg}</div>}

        <div className="rr-hud">
          {telemetry?.fallen ? (
            <button type="button" className="rr-pill is-fall" onClick={handleReset}>
              <span className="rr-dot is-fall" />
              Fallen (&gt;45°) · Click to reset
            </button>
          ) : (
            <span className="rr-pill">
              <span className={`rr-dot ${!playing ? "is-paused" : ""}`} />
              50 Hz · {brainId}
            </span>
          )}
          <div className="rr-cam-group" role="group" aria-label="Camera angle">
            <button type="button" aria-pressed={camera === "three-quarter"} onClick={() => handleCamera("three-quarter")}>
              3/4
            </button>
            <button type="button" aria-pressed={camera === "side"} onClick={() => handleCamera("side")}>
              Side
            </button>
          </div>
        </div>
      </div>

      <div className="lx-body">
        {/* Brain selector */}
        <div>
          <div className="rr-brains" role="group" aria-label="RL policy checkpoint">
            {catalog.map((b) => (
              <button
                key={b.id}
                type="button"
                className="rr-brain-btn"
                aria-pressed={brainId === b.id}
                onClick={() => switchBrain(b.id as BrainId)}
              >
                <span>{b.label.split(" · ")[0]}</span>
                <span className={`rr-badge ${b.badge === "Fixed" ? "is-fixed" : b.badge === "Bug" ? "is-bug" : ""}`}>
                  {b.badge}
                </span>
              </button>
            ))}
          </div>
          <p className="lx-note" style={{ marginTop: 6 }}>{activeBrainInfo.summary}</p>
        </div>

        {/* Drive + Height + Shove */}
        <div className="rr-controls">
          <div className="rr-dpad" aria-label="Drive controls (hold to move, or click and use WASD)">
            <button type="button" className={`up ${driveInput.fwd ? "is-active" : ""}`} title="Drive forward (W)" {...holdProps("fwd")}>
              ↑
            </button>
            <button type="button" className={`left ${driveInput.left ? "is-active" : ""}`} title="Turn left (A)" {...holdProps("left")}>
              ←
            </button>
            <button type="button" className={`down ${driveInput.rev ? "is-active" : ""}`} title="Reverse (S)" {...holdProps("rev")}>
              ↓
            </button>
            <button type="button" className={`right ${driveInput.right ? "is-active" : ""}`} title="Turn right (D)" {...holdProps("right")}>
              →
            </button>
          </div>

          <div className="rr-actions">
            <label className="lx-slider">
              <span>Leg height</span>
              <input
                type="range"
                min={80}
                max={135}
                step={1}
                value={heightMm}
                onChange={(e) => setHeightMm(Number(e.target.value))}
              />
              <output>{heightMm} mm</output>
            </label>
            <div className="lx-row">
              <button type="button" className="lx-btn is-primary" onClick={handleShove} disabled={status !== "ready"}>
                Shove! (0.20 N·s)
              </button>
              <button type="button" className="lx-btn" onClick={handleReset} disabled={status !== "ready"}>
                Reset
              </button>
              <button type="button" className="lx-btn" onClick={() => setPlaying((p) => !p)} disabled={status !== "ready"}>
                {playing ? "Pause" : "Resume"}
              </button>
            </div>
          </div>
        </div>

        {/* Live Telemetry Strip */}
        {telemetry && (
          <div className="rr-stats-grid" aria-live="off">
            <div className="rr-stat">
              <span>Pitch</span>
              <b className={Math.abs(telemetry.pitchDeg) > 15 ? "is-warn" : ""}>{telemetry.pitchDeg.toFixed(1)}°</b>
            </div>
            <div className="rr-stat">
              <span>Speed</span>
              <b>{telemetry.forwardSpeed.toFixed(2)} m/s</b>
            </div>
            <div className="rr-stat">
              <span>Height</span>
              <b>{telemetry.heightMm.toFixed(0)} mm</b>
            </div>
            <div className="rr-stat">
              <span>Hold drift</span>
              <b className={Math.abs(telemetry.holdCm) > 2.5 ? "is-warn" : ""}>{telemetry.holdCm.toFixed(1)} cm</b>
            </div>
            <div className="rr-stat">
              <span>2.5–5 Hz rock</span>
              <b className={telemetry.rockRms > 0.1 ? "is-warn" : ""}>{telemetry.rockRms.toFixed(3)} rad/s</b>
            </div>
            <div className="rr-stat">
              <span>9–13 Hz buzz</span>
              <b className={telemetry.buzzRms > 0.08 ? "is-warn" : ""}>{telemetry.buzzRms.toFixed(3)} rad/s</b>
            </div>
          </div>
        )}

        {/* Optional Brain I/O Live Inspector */}
        {showInspector && telemetry?.obs && (
          <div className="rr-inspector" aria-label="Neural policy inputs and outputs">
            <div className="rr-insp-head">
              <span>Policy I/O · 78 → 128 → 128 → 4 tanh MLP</span>
              <span>50 Hz frame</span>
            </div>
            <div className="rr-insp-bars">
              {[
                { label: "In: Pitch", val: `${telemetry.obs.pitchDeg.toFixed(1)}°`, norm: telemetry.obs.pitchDeg / 20, out: false },
                { label: "In: Gyro Y", val: `${telemetry.obs.gyroY.toFixed(2)} rad/s`, norm: telemetry.obs.gyroY / 2.5, out: false },
                { label: "In: Wheel vel", val: `${telemetry.obs.wheelVel.toFixed(1)} rad/s`, norm: telemetry.obs.wheelVel / 10, out: false },
                { label: "Out: Wheel L", val: `${telemetry.obs.actWheelL.toFixed(2)}`, norm: telemetry.obs.actWheelL, out: true },
                { label: "Out: Wheel R", val: `${telemetry.obs.actWheelR.toFixed(2)}`, norm: telemetry.obs.actWheelR, out: true },
                { label: "Out: Hip ofs", val: `${telemetry.obs.actHipAvg.toFixed(2)}`, norm: telemetry.obs.actHipAvg, out: true },
              ].map((b) => {
                const pct = Math.min(50, Math.abs(b.norm) * 50);
                const left = b.norm >= 0 ? 50 : 50 - pct;
                return (
                  <div key={b.label} className="rr-insp-bar">
                    <span>
                      {b.label} <b>{b.val}</b>
                    </span>
                    <div className="rr-insp-track">
                      <div className={`rr-insp-fill ${b.out ? "is-out" : ""}`} style={{ left: `${left}%`, width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Rolling 5s Charts */}
        {!compact && plotRows.length > 2 && (
          <div className="rr-plots">
            <div className="rr-plot-card">
              <div className="rr-plot-head">
                <span>Body pitch (last 5 s)</span>
                <b>{telemetry?.pitchDeg.toFixed(1) ?? "0.0"}°</b>
              </div>
              <CurvePlot series={pitchSeries} duration={dur} range={[-20, 20]} yLabel="deg" height={115} format={(v) => `${v.toFixed(0)}°`} />
            </div>
            <div className="rr-plot-card">
              <div className="rr-plot-head">
                <span>Forward speed vs. command</span>
                <b>{telemetry?.forwardSpeed.toFixed(2) ?? "0.00"} m/s</b>
              </div>
              <CurvePlot series={speedSeries} duration={dur} range={[-0.18, 0.22]} yLabel="m/s" height={115} format={(v) => v.toFixed(2)} />
            </div>
          </div>
        )}

        {/* Sim-to-Real Disturbance Drawer */}
        <details className="rr-drawer" open={showFaults || (mode === "full" && !compact)}>
          <summary>Sim-to-real hardware disturbances &amp; report-card presets</summary>
          <div className="rr-drawer-body">
            <div className="lx-row">
              {(["normal", "stress", "hard-plant", "frozen-hips"] as PresetId[]).map((pid) => (
                <button key={pid} type="button" className="lx-btn" onClick={() => applyPreset(pid)}>
                  {PRESETS[pid].label}
                </button>
              ))}
            </div>
            <div className="lx-sliders">
              <label className="lx-slider">
                <span>Cmd delay</span>
                <input
                  type="range"
                  min={0}
                  max={40}
                  step={2}
                  value={params.actDelayMs}
                  onChange={(e) => updateParams({ actDelayMs: Number(e.target.value) })}
                />
                <output>{params.actDelayMs} ms</output>
              </label>
              <label className="lx-slider">
                <span>Deadband</span>
                <input
                  type="range"
                  min={0}
                  max={0.06}
                  step={0.005}
                  value={params.wheelDeadband}
                  onChange={(e) => updateParams({ wheelDeadband: Number(e.target.value) })}
                />
                <output>{params.wheelDeadband.toFixed(3)}</output>
              </label>
              <label className="lx-slider">
                <span>Hip flex k</span>
                <input
                  type="range"
                  min={10}
                  max={40}
                  step={1}
                  value={params.hipSpringK}
                  onChange={(e) => updateParams({ hipSpringK: Number(e.target.value) })}
                />
                <output>{params.hipSpringK} Nm</output>
              </label>
              <label className="lx-slider">
                <span>Battery</span>
                <input
                  type="range"
                  min={9.4}
                  max={12.6}
                  step={0.1}
                  value={params.batteryVolts}
                  onChange={(e) => updateParams({ batteryVolts: Number(e.target.value) })}
                />
                <output>{params.batteryVolts.toFixed(1)} V</output>
              </label>
              {showFaults && (
                <>
                  <label className="lx-slider">
                    <span>CoM shift</span>
                    <input
                      type="range"
                      min={-15}
                      max={15}
                      step={1}
                      value={params.comShiftMm ?? 0}
                      onChange={(e) => updateParams({ comShiftMm: Number(e.target.value) })}
                    />
                    <output>{(params.comShiftMm ?? 0) >= 0 ? `+${params.comShiftMm ?? 0}` : params.comShiftMm} mm</output>
                  </label>
                  <label className="lx-slider">
                    <span>Gyro noise</span>
                    <input
                      type="range"
                      min={0}
                      max={0.25}
                      step={0.01}
                      value={params.gyroNoise ?? 0}
                      onChange={(e) => updateParams({ gyroNoise: Number(e.target.value) })}
                    />
                    <output>{(params.gyroNoise ?? 0).toFixed(2)} r/s</output>
                  </label>
                </>
              )}
            </div>
            <label className="lx-switch">
              <input
                type="checkbox"
                checked={params.freezeHips}
                onChange={(e) => updateParams({ freezeHips: e.target.checked })}
              />
              Freeze hips at 120 mm (<code>--freeze-hips</code> wheel-only balance test)
            </label>
          </div>
        </details>

        {challenge && (
          <div className={`acad-challenge ${challengeDone ? "is-done" : ""}`}>
            <span className="acad-ch-tag">{challengeDone ? "Passed ✓" : "Lab challenge"}</span>
            {challenge === "shove-recover" ? (
              <span>
                Select <b>drive_039</b>, press <b>Shove! (0.20 N·s)</b>, and stay upright for 3.0 s below 15° pitch.
              </span>
            ) : (
              <span>
                Inject a real fault (e.g., <b>Cmd delay ≥ 24 ms</b>, <b>Hip flex ≤ 12 Nm</b>, or <b>[STRESS]</b>) until{" "}
                2.5–5 Hz rock (≥ 0.07 rad/s) or 9–13 Hz buzz (≥ 0.05 rad/s) triggers.
              </span>
            )}
          </div>
        )}
      </div>

      <figcaption className="lx-caption">
        {caption ?? (
          <>
            <b>Live MuJoCo-WASM · Real exported policy weights.</b> Drag to orbit · Hold arrows or click here &amp; use{" "}
            <code>W A S D</code> to drive · Press <code>Space</code> to shove.
          </>
        )}
      </figcaption>
    </figure>
  );
}
