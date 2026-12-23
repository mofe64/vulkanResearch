import { useCallback, useState } from "react";
import orionSample from "../../data/orion/servo-tracking.json";
import CurvePlot from "../kit/CurvePlot";
import "../kit/kit.css";
import "./hardware.css";
import { analyzeOrionCapture, analyzeRoadRunnerCsv, formatDoctorMarkdown, type DoctorReport } from "./logDoctor";

interface Props {
  defaultRobot?: "roadrunner-mini" | "orion";
}

export default function HardwareDoctor({ defaultRobot = "roadrunner-mini" }: Props) {
  const [report, setReport] = useState<DoctorReport | null>(null);
  const [orionJointIdx, setOrionJointIdx] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadText = useCallback((text: string, filename: string) => {
    setError(null);
    try {
      const lower = filename.toLowerCase();
      if (lower.endsWith(".csv") || (!lower.endsWith(".json") && !lower.endsWith(".jsonl") && text.startsWith("t,"))) {
        setReport(analyzeRoadRunnerCsv(text, filename));
      } else {
        const rep = analyzeOrionCapture(text, filename);
        setOrionJointIdx(Math.min(1, rep.joints.length - 1));
        setReport(rep);
      }
    } catch (e) {
      setError((e as Error).message);
      setReport(null);
    }
  }, []);

  const loadSample = async (kind: "rr-pass" | "rr-rock" | "orion") => {
    setLoading(true);
    setReport(null);
    setError(null);
    try {
      if (kind === "orion") {
        setReport(analyzeOrionCapture(JSON.stringify(orionSample), "orion-servo-tracking.json"));
        setOrionJointIdx(Math.min(3, Object.keys(orionSample.joints).length - 1));
      } else {
        const file = kind === "rr-pass" ? "roadrunner-pass.csv" : "roadrunner-rocking.csv";
        const res = await fetch(`/bench/samples/${file}`);
        if (!res.ok) throw new Error(`HTTP ${res.status} loading sample log`);
        const txt = await res.text();
        setReport(analyzeRoadRunnerCsv(txt, file));
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const copyReport = async () => {
    if (!report) return;
    const md = formatDoctorMarkdown(report);
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      // ignore headless clipboard refusal
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const downloadReport = () => {
    if (!report) return;
    const md = formatDoctorMarkdown(report);
    const stem = report.filename.replace(/\.[^.]+$/, "");
    const blob = new Blob([md + "\n"], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${stem}-report.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const issueHref = report
    ? (() => {
        const repo = report.kind === "roadrunner" ? "https://github.com/mofe64/roadRunnerMiniV1" : "https://github.com/mofe64/orion";
        const status =
          report.kind === "roadrunner"
            ? report.marksPass && report.rock35Pass
              ? "PASS"
              : "FAIL"
            : `${report.worstLagMs}ms lag`;
        const title = encodeURIComponent(`[Log Doctor] ${report.filename} (${status})`);
        const body = encodeURIComponent(formatDoctorMarkdown(report));
        return `${repo}/issues/new?title=${title}&body=${body}`;
      })()
    : "#";

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadText(String(reader.result ?? ""), file.name);
    reader.readAsText(file);
  };

  return (
    <figure className="hw-doc" aria-label="Browser robot log analyzer">
      <header className="hw-head">
        <div className="hw-title">
          <strong>Run Log Checker</strong>
          <span>
            Drop a Raspberry Pi log (<code>.csv</code> for Road Runner Mini, <code>.jsonl</code> or <code>.json</code> for Orion) to check
            rocking, buzz, and servo tracking
          </span>
        </div>
      </header>

      <div className="hw-body">
        <label
          className={`hw-dropzone ${dragging ? "is-drag" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
        >
          <input type="file" accept=".csv,.jsonl,.json" onChange={(e) => handleFiles(e.target.files)} />
          <strong>Drop a robot log file here, or click to choose</strong>
          <div className="lx-note" style={{ marginTop: 4 }}>
            Runs in your browser. Nothing is uploaded.
          </div>
        </label>

        <div className="lx-row">
          <span className="lx-label">Try a real lab log</span>
          {defaultRobot === "roadrunner-mini" ? (
            <>
              <button type="button" className="lx-btn is-primary" disabled={loading} onClick={() => loadSample("rr-pass")}>
                Road Runner · Clean Pass
              </button>
              <button type="button" className="lx-btn" disabled={loading} onClick={() => loadSample("rr-rock")}>
                Road Runner · 3.5 Hz Rocking Fail
              </button>
              <button type="button" className="lx-btn" disabled={loading} onClick={() => loadSample("orion")}>
                Orion · Servo Tracking
              </button>
            </>
          ) : (
            <>
              <button type="button" className="lx-btn is-primary" disabled={loading} onClick={() => loadSample("orion")}>
                Orion · Real Servo Tracking
              </button>
              <button type="button" className="lx-btn" disabled={loading} onClick={() => loadSample("rr-pass")}>
                Road Runner · Clean Pass
              </button>
              <button type="button" className="lx-btn" disabled={loading} onClick={() => loadSample("rr-rock")}>
                Road Runner · 3.5 Hz Rocking Fail
              </button>
            </>
          )}
        </div>

        {error && <div className="lx-error">{error}</div>}

        {report?.kind === "roadrunner" && (
          <>
            <div className={`hw-verdict ${report.marksPass && report.rock35Pass ? "is-pass" : "is-fail"}`}>
              <div>
                <strong className="hw-mono">{report.filename}</strong>{" "}
                <span className="lx-note">
                  · {report.durationSec.toFixed(1)} s ({report.samples} steps at 50 Hz)
                </span>
              </div>
              <div className="lx-row">
                <span className="hw-verdict-badge">
                  {report.marksPass && report.rock35Pass ? "PASS" : "FAIL"}
                </span>
              </div>
            </div>

            <div className="lx-stats">
              <span>
                2.5–5 Hz rock:{" "}
                <b className={report.band25to5 >= 0.1 ? "ex-warn" : ""}>{report.band25to5.toFixed(3)} rad/s</b> (&lt; 0.10)
              </span>
              <span>
                9–13 Hz buzz:{" "}
                <b className={report.isBuzzing ? "ex-warn" : ""}>{(report.buzzShare * 100).toFixed(0)}%</b> ({report.buzzRms.toFixed(2)} rad/s)
              </span>
              <span>
                Gyro RMS: <b className={report.gyroRms >= 0.3 ? "ex-warn" : ""}>{report.gyroRms.toFixed(2)} rad/s</b>
              </span>
              <span>
                Wheel flips: <b className={report.flipsPerSec >= 5 ? "ex-warn" : ""}>{report.flipsPerSec.toFixed(1)}/s</b>
              </span>
              <span>
                Mean wheel effort: <b className={report.wheelAbsMean >= 0.2 ? "ex-warn" : ""}>{report.wheelAbsMean.toFixed(3)}</b>
              </span>
              <span>
                Wheel speed RMS: <b className={report.wheelVelRms >= 0.05 ? "ex-warn" : ""}>{report.wheelVelRms.toFixed(3)} m/s</b>
              </span>
              <span>
                Effort growth: <b className={report.growth > 1.2 ? "ex-warn" : ""}>{report.growth.toFixed(2)}×</b>
              </span>
              <span>
                Standing creep:{" "}
                <b className={report.standingCreepM >= 0.5 ? "ex-warn" : ""}>{report.standingCreepM.toFixed(2)} m</b>
              </span>
              {Number.isFinite(report.batteryVolts) && (
                <span>
                  Battery:{" "}
                  <b className={report.batteryVolts < 12.2 ? "ex-warn" : ""}>{report.batteryVolts.toFixed(1)} V</b>
                </span>
              )}
            </div>

            <div className="hw-plots">
              <div>
                <div className="lx-label" style={{ marginBottom: 4 }}>
                  Pitch gyro rate (rad/s)
                </div>
                <CurvePlot
                  series={[{ label: "wy", points: report.gyroTrace, tone: "ink" }]}
                  duration={report.durationSec}
                  yLabel="rad/s"
                  height={145}
                />
              </div>
              <div>
                <div className="lx-label" style={{ marginBottom: 4 }}>
                  FFT spectrum (0.5–20 Hz)
                </div>
                <CurvePlot
                  series={[{ label: "FFT", points: report.fftSpectrum, tone: "heat" }]}
                  duration={20}
                  marks={[
                    { t: 2.5, label: "2.5 Hz rock" },
                    { t: 5.0 },
                    { t: 9.0, label: "9–13 Hz buzz" },
                    { t: 13.0 },
                  ]}
                  yLabel="amp"
                  height={145}
                />
              </div>
            </div>

            <ul className="hw-fixes">
              {report.recommendations.map((rec, idx) => (
                <li key={idx} className={rec.ok ? "is-ok" : ""}>
                  <b>{rec.title}</b>
                  {rec.detail}
                </li>
              ))}
            </ul>
          </>
        )}

        {report?.kind === "orion" && (
          <>
            <div className="hw-verdict">
              <div>
                <strong className="hw-mono">{report.filename}</strong>{" "}
                <span className="lx-note">
                  · motion <code>{report.motionName}</code> · {report.durationSec.toFixed(1)} s @ {report.updateHz} Hz
                </span>
              </div>
              <span className="hw-verdict-badge">Orion Capture</span>
            </div>

            <div className="lx-row">
              {report.joints.map((j, i) => (
                <button
                  key={j.joint}
                  type="button"
                  className="lx-btn"
                  aria-pressed={orionJointIdx === i}
                  onClick={() => setOrionJointIdx(i)}
                >
                  {j.label} ({j.lagMs} ms)
                </button>
              ))}
            </div>

            {report.joints[orionJointIdx] && (
              <div>
                <div className="lx-stats" style={{ marginBottom: 6 }}>
                  <span>
                    Estimated lag: <b>{report.joints[orionJointIdx].lagMs} ms</b>
                  </span>
                  <span>
                    RMS tracking error: <b>{report.joints[orionJointIdx].rmsErrorDeg.toFixed(1)}°</b>
                  </span>
                </div>
                <CurvePlot
                  series={[
                    { label: "Asked", points: report.joints[orionJointIdx].commanded, tone: "ink", dashed: true },
                    { label: "Actual", points: report.joints[orionJointIdx].measured, tone: "heat" },
                  ]}
                  duration={report.durationSec}
                  yLabel="deg"
                  height={175}
                />
              </div>
            )}

            <ul className="hw-fixes">
              {report.recommendations.map((rec, idx) => (
                <li key={idx} className={rec.ok ? "is-ok" : ""}>
                  <b>{rec.title}</b>
                  {rec.detail}
                </li>
              ))}
            </ul>
          </>
        )}

        {report && (
          <div className="lx-row" style={{ paddingTop: 6, borderTop: "1px solid var(--rule-soft)" }}>
            <span className="lx-label">Export report</span>
            <button type="button" className="lx-btn" onClick={copyReport}>
              {copied ? "Copied ✓" : "Copy Markdown report"}
            </button>
            <button type="button" className="lx-btn" onClick={downloadReport}>
              Download .md
            </button>
            <a className="lx-btn is-primary" href={issueHref} target="_blank" rel="noopener">
              Report issue on GitHub ↗
            </a>
          </div>
        )}
      </div>

      <figcaption className="lx-caption">
        Road Runner Mini uses 50 Hz CSV logs. Orion accepts tracking JSON or raw JSONL and shows
        the first run with at least 10 samples.
      </figcaption>
    </figure>
  );
}
