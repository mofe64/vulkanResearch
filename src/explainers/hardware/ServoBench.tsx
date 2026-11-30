import { useCallback, useEffect, useRef, useState } from "react";
import "../kit/kit.css";
import "./hardware.css";
import {
  isWebSerialSupported,
  MODE_POSITION,
  MODE_PWM,
  MockStsBus,
  type ServoBusClient,
  type ServoReading,
  WebSerialStsBus,
} from "./stsWebSerial";

export type RobotHardwareId = "orion" | "roadrunner-mini";

interface ServoSlot {
  id: number;
  name: string;
  mode: number;
  bus: string;
}

interface BusProfile {
  key: string;
  label: string;
  targetVolts: number;
  voltMin: number;
  voltMax: number;
  note: string;
  slots: ServoSlot[];
}

const PROFILES: Record<RobotHardwareId, { name: string; warning?: string; buses: BusProfile[] }> = {
  orion: {
    name: "Orion V2.1",
    buses: [
      {
        key: "orion-6v",
        label: "Single 6 V servo bus (IDs 1–5)",
        targetVolts: 6.0,
        voltMin: 5.5,
        voltMax: 6.6,
        note: "Power the Waveshare servo board from the 6 V 5 A supply only. Connect one new servo at a time to assign its ID.",
        slots: [
          { id: 1, name: "Base yaw", mode: MODE_POSITION, bus: "orion-6v" },
          { id: 2, name: "Shoulder pitch", mode: MODE_POSITION, bus: "orion-6v" },
          { id: 3, name: "Elbow pitch", mode: MODE_POSITION, bus: "orion-6v" },
          { id: 4, name: "Head pitch", mode: MODE_POSITION, bus: "orion-6v" },
          { id: 5, name: "Head roll", mode: MODE_POSITION, bus: "orion-6v" },
        ],
      },
    ],
  },
  "roadrunner-mini": {
    name: "Road Runner Mini v1",
    warning:
      "Two separate buses: Bus 1 (hips & head) runs at 7.4 V from UBEC 2. Bus 2 (wheels) runs at 3S battery voltage (11.1–12.6 V). Never connect both buses to the same adapter.",
    buses: [
      {
        key: "legs",
        label: "Bus 1 · Legs & Head (7.4 V UBEC 2 · IDs 1–6)",
        targetVolts: 7.4,
        voltMin: 6.8,
        voltMax: 8.2,
        note: "Four 7.4 V hip servos plus head yaw & pitch. All six run in Position mode (0).",
        slots: [
          { id: 1, name: "Head pitch", mode: MODE_POSITION, bus: "legs" },
          { id: 2, name: "Head yaw", mode: MODE_POSITION, bus: "legs" },
          { id: 3, name: "Hip front R", mode: MODE_POSITION, bus: "legs" },
          { id: 4, name: "Hip front L", mode: MODE_POSITION, bus: "legs" },
          { id: 5, name: "Hip rear R", mode: MODE_POSITION, bus: "legs" },
          { id: 6, name: "Hip rear L", mode: MODE_POSITION, bus: "legs" },
        ],
      },
      {
        key: "wheels",
        label: "Bus 2 · Wheels (3S Battery · IDs 11–12)",
        targetVolts: 11.8,
        voltMin: 9.8,
        voltMax: 12.8,
        note: "Two ST3215-HS wheel servos. Assigning IDs here also switches each wheel into PWM mode (2).",
        slots: [
          { id: 11, name: "Wheel L (HS)", mode: MODE_PWM, bus: "wheels" },
          { id: 12, name: "Wheel R (HS)", mode: MODE_PWM, bus: "wheels" },
        ],
      },
    ],
  },
};

interface Props {
  robot?: RobotHardwareId;
  allowSwitch?: boolean;
}

export default function ServoBench({ robot = "roadrunner-mini", allowSwitch = false }: Props) {
  const [selectedRobot, setSelectedRobot] = useState<RobotHardwareId>(robot);
  const profile = PROFILES[selectedRobot];
  const [busIdx, setBusIdx] = useState(0);
  const activeBus = profile.buses[busIdx] ?? profile.buses[0];

  const busRef = useRef<ServoBusClient | null>(null);
  const [connState, setConnState] = useState<"disconnected" | "real" | "sim">("disconnected");
  const [readings, setReadings] = useState<ServoReading[]>([]);
  const [targetId, setTargetId] = useState<number>(activeBus.slots[0].id);
  const [logLine, setLogLine] = useState<string>("Plug your Waveshare USB bus adapter into this computer, or try the simulated bus.");
  const [busy, setBusy] = useState(false);
  const [serialSupported, setSerialSupported] = useState(false);

  useEffect(() => {
    setSerialSupported(isWebSerialSupported());
  }, []);

  useEffect(() => {
    setBusIdx(0);
    setTargetId(PROFILES[selectedRobot].buses[0].slots[0].id);
  }, [selectedRobot]);

  useEffect(() => {
    setTargetId(activeBus.slots[0].id);
    if (connState === "sim" && busRef.current instanceof MockStsBus) {
      busRef.current.setScenario(
        "wired",
        activeBus.slots.map((s) => s.id),
        activeBus.targetVolts,
      );
      void refreshScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busIdx, selectedRobot]);

  useEffect(() => {
    return () => {
      void busRef.current?.disconnect();
    };
  }, []);

  const refreshScan = useCallback(async (client: ServoBusClient | null = busRef.current) => {
    if (!client) return;
    setBusy(true);
    try {
      const scanRange = Array.from({ length: 16 }, (_, i) => i + 1);
      const ids = await client.scan(scanRange);
      const list: ServoReading[] = [];
      for (const id of ids) {
        const t = await client.readTelemetry(id);
        if (t) list.push(t);
      }
      setReadings(list);
      setLogLine(
        ids.length === 0
          ? "No servos answered on 1,000,000 baud. Check power supply and USB switch on the Waveshare adapter."
          : `Found ${ids.length} servo${ids.length === 1 ? "" : "s"}: IDs [${ids.join(", ")}].`,
      );
    } catch (e) {
      setLogLine((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  const connectReal = async () => {
    setBusy(true);
    try {
      await busRef.current?.disconnect();
      const bus = new WebSerialStsBus();
      await bus.connect();
      busRef.current = bus;
      setConnState("real");
      await refreshScan(bus);
    } catch (e) {
      setLogLine((e as Error).message);
      setConnState("disconnected");
    } finally {
      setBusy(false);
    }
  };

  const connectSim = async (scenario: "fresh" | "wired" = "fresh") => {
    setBusy(true);
    try {
      await busRef.current?.disconnect();
      const sim = new MockStsBus(
        activeBus.targetVolts,
        activeBus.slots.map((s) => s.id),
        scenario,
      );
      await sim.connect();
      busRef.current = sim;
      setConnState("sim");
      await refreshScan(sim);
      if (scenario === "fresh") {
        setLogLine("Simulated fresh servo (factory ID 1) connected. Pick a target joint below and click Assign ID.");
      }
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    await busRef.current?.disconnect();
    busRef.current = null;
    setConnState("disconnected");
    setReadings([]);
    setLogLine("Disconnected.");
  };

  const assignTargetId = async () => {
    const bus = busRef.current;
    if (!bus) return;
    const slot = activeBus.slots.find((s) => s.id === targetId);
    if (!slot) return;
    setBusy(true);
    try {
      const ids = await bus.scan(Array.from({ length: 16 }, (_, i) => i + 1));
      if (ids.length !== 1) {
        setLogLine(
          `Safety block: found ${ids.length} servos (${ids.join(", ") || "none"}). Connect exactly ONE servo at a time to assign an ID.`,
        );
        return;
      }
      const oldId = ids[0];
      const okId = oldId === slot.id ? true : await bus.setId(oldId, slot.id);
      if (!okId) {
        setLogLine(`Failed to change ID ${oldId} -> ${slot.id}. Check servo power.`);
        return;
      }
      await bus.setMode(slot.id, slot.mode);
      await refreshScan(bus);
      setLogLine(
        `Assigned ${slot.name}: ID ${oldId} -> ${slot.id} (${slot.mode === MODE_PWM ? "PWM mode" : "Position mode"}).`,
      );
    } finally {
      setBusy(false);
    }
  };

  const moveServo = async (id: number, raw: number) => {
    const bus = busRef.current;
    if (!bus) return;
    await bus.setTorque(id, true);
    await bus.setGoalPos(id, raw);
    const updated = await bus.readTelemetry(id);
    if (updated) {
      setReadings((prev) => prev.map((r) => (r.id === id ? updated : r)));
    }
  };

  const releaseTorque = async (id: number) => {
    const bus = busRef.current;
    if (!bus) return;
    await bus.setTorque(id, false);
    const updated = await bus.readTelemetry(id);
    if (updated) {
      setReadings((prev) => prev.map((r) => (r.id === id ? updated : r)));
    }
  };

  const foundSet = new Set(readings.map((r) => r.id));

  return (
    <figure className="hw-bench" aria-label={`${profile.name} WebSerial servo bench`}>
      <header className="hw-head">
        <div className="hw-title">
          <strong>Servo Bench · {profile.name}</strong>
          <span>Scan, assign IDs, verify voltage, and center horns over USB (1,000,000 baud)</span>
        </div>
        <div className="lx-row">
          {allowSwitch && (
            <select
              className="lx-btn"
              aria-label="Robot profile"
              value={selectedRobot}
              onChange={(e) => setSelectedRobot(e.target.value as RobotHardwareId)}
            >
              <option value="roadrunner-mini">Road Runner Mini</option>
              <option value="orion">Orion V2.1</option>
            </select>
          )}
          <span
            className={`hw-status ${connState === "real" ? "is-live" : connState === "sim" ? "is-sim" : ""}`}
          >
            <span className="hw-status-dot" />
            {connState === "real" ? "USB Connected" : connState === "sim" ? "Simulated Bus" : "Not connected"}
          </span>
        </div>
      </header>

      {profile.warning && <div className="hw-warn"><b>Bus isolation</b> {profile.warning}</div>}

      <div className="hw-body">
        {/* Bus selector + Connect controls */}
        <div className="lx-row">
          {profile.buses.length > 1 &&
            profile.buses.map((b, i) => (
              <button
                key={b.key}
                type="button"
                className="lx-btn"
                aria-pressed={busIdx === i}
                onClick={() => setBusIdx(i)}
              >
                {b.label.split("·")[0].trim()} ({b.targetVolts} V)
              </button>
            ))}
          <button
            type="button"
            className="lx-btn is-primary"
            onClick={connectReal}
            disabled={!serialSupported || busy}
            title={serialSupported ? "Connect Waveshare USB servo adapter" : "Requires Chrome or Edge"}
          >
            {serialSupported ? "Connect USB Adapter" : "WebSerial needs Chrome/Edge"}
          </button>
          <button type="button" className="lx-btn" onClick={() => connectSim("fresh")} disabled={busy}>
            Simulate 1 fresh servo
          </button>
          <button type="button" className="lx-btn" onClick={() => connectSim("wired")} disabled={busy}>
            Simulate full bus
          </button>
          {connState !== "disconnected" && (
            <>
              <button type="button" className="lx-btn" onClick={() => refreshScan()} disabled={busy}>
                Rescan
              </button>
              <button type="button" className="lx-btn" onClick={disconnect} disabled={busy}>
                Disconnect
              </button>
            </>
          )}
        </div>

        <p className="lx-note">{activeBus.note}</p>

        {/* Expected IDs checklist */}
        <div>
          <div className="lx-label" style={{ marginBottom: 6 }}>
            1. Pick joint &amp; assign ID (one servo plugged in at a time)
          </div>
          <ul className="hw-checklist">
            {activeBus.slots.map((s) => {
              const found = foundSet.has(s.id);
              const selected = targetId === s.id;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    className={`hw-slot ${found ? "is-found" : ""} ${selected ? "is-selected" : ""}`}
                    style={{ width: "100%", textAlign: "left", cursor: "pointer" }}
                    onClick={() => setTargetId(s.id)}
                  >
                    <div className="hw-slot-top">
                      <span className="hw-slot-id">ID {s.id}</span>
                      <span className="hw-slot-meta">{found ? "Seen" : s.mode === MODE_PWM ? "PWM" : "Pos"}</span>
                    </div>
                    <span className="hw-slot-name">{s.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="lx-row" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="lx-btn is-primary"
              disabled={connState === "disconnected" || busy}
              onClick={assignTargetId}
            >
              Scan single servo &amp; set ID → {targetId}
            </button>
            <span className="lx-note">{logLine}</span>
          </div>
        </div>

        {/* Live Telemetry & Horn Centering */}
        {readings.length > 0 && (
          <div className="hw-table-wrap">
            <table className="hw-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Role</th>
                  <th>Angle</th>
                  <th>Voltage</th>
                  <th>Temp</th>
                  <th>Mode</th>
                  <th>Horn &amp; Safety</th>
                </tr>
              </thead>
              <tbody>
                {readings.map((r) => {
                  const slot = activeBus.slots.find((s) => s.id === r.id);
                  const voltOk = r.volts >= activeBus.voltMin && r.volts <= activeBus.voltMax;
                  return (
                    <tr key={r.id}>
                      <td className="hw-mono">{r.id}</td>
                      <td>{slot?.name ?? "Unassigned"}</td>
                      <td className="hw-mono">
                        {r.deg.toFixed(1)}° ({r.posRaw})
                      </td>
                      <td className={`hw-mono ${!voltOk ? "ex-warn" : ""}`}>
                        {r.volts.toFixed(1)} V {!voltOk ? "⚠" : ""}
                      </td>
                      <td className="hw-mono">{r.tempC}°C</td>
                      <td className="hw-mono">{r.mode === MODE_PWM ? "PWM" : "Position"}</td>
                      <td>
                        <div className="lx-row">
                          {r.mode === MODE_POSITION && (
                            <>
                              <button
                                type="button"
                                className="lx-btn"
                                onClick={() => moveServo(r.id, 2048)}
                              >
                                Center (2048)
                              </button>
                              <button
                                type="button"
                                className="lx-btn"
                                onClick={() => moveServo(r.id, r.posRaw > 2048 ? 1934 : 2162)}
                              >
                                Nudge ±10°
                              </button>
                            </>
                          )}
                          <button type="button" className="lx-btn" onClick={() => releaseTorque(r.id)}>
                            Torque off
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <figcaption className="lx-caption">
        <b>Runs locally in Chrome/Edge over WebSerial.</b> Nothing leaves your computer; simulated mode lets you test
        ID assignment and horn centering without hardware.
      </figcaption>
    </figure>
  );
}
