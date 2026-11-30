import { useState } from "react";
import "../kit/kit.css";
import "./community.css";

export default function BuildSubmitForm() {
  const [robot, setRobot] = useState<"roadrunner-mini" | "orion">("roadrunner-mini");
  const [builder, setBuilder] = useState("");
  const [location, setLocation] = useState("");
  const [cadRev, setCadRev] = useState("S72");
  const [status, setStatus] = useState<"Working" | "In progress" | "Modified">("Working");
  const [mods, setMods] = useState("Stock BOM + PLA printed parts");
  const [summary, setSummary] = useState("");
  const [copied, setCopied] = useState(false);

  const safeBuilder = builder.trim() || "your-name";
  const slugName = safeBuilder.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "builder";
  const robotLabel = robot === "roadrunner-mini" ? "Road Runner Mini" : "Orion V2.1";
  const filename = `${robot}-community-${slugName}.md`;

  const markdownSnippet = `---
title: "${robotLabel} · ${safeBuilder}"
serial: "#002"
robot: ${robot}
builder: ${JSON.stringify(safeBuilder)}
location: ${JSON.stringify(location.trim() || "Earth")}
date: ${new Date().toISOString().slice(0, 10)}
cadRev: ${JSON.stringify(cadRev.trim() || (robot === "roadrunner-mini" ? "S72" : "V2.1"))}
status: "${status}"
photo: "/art/${robot === "roadrunner-mini" ? "roadrunner-mini-v1-poster.png" : "orion-v2-poster.png"}"
summary: ${JSON.stringify(summary.trim() || `Built ${robotLabel} following the step-by-step guide and bench checklist.`)}
mods:
  - ${JSON.stringify(mods.trim() || "Stock build")}
---
Build notes, tuning highlights, or photos from your workshop.
`;

  const issueHref = (() => {
    const repo =
      robot === "roadrunner-mini"
        ? "https://github.com/mofe64/roadRunnerMiniV1"
        : "https://github.com/mofe64/orion";
    const title = encodeURIComponent(`[Build Showcase] ${robotLabel} by ${safeBuilder}`);
    const body = encodeURIComponent(
      `Here is my ${robotLabel} build entry (\`src/content/builds/${filename}\`):\n\n\`\`\`markdown\n${markdownSnippet}\`\`\`\n\n(Attach photos or a short video clip below!)`,
    );
    return `${repo}/issues/new?title=${title}&body=${body}`;
  })();

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(markdownSnippet);
    } catch {
      // ignore headless clipboard refusal
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div id="submit" className="bld-submit" aria-label="Submit your community build">
      <div>
        <span className="lx-label">I built one · Share your unit</span>
        <h2 style={{ fontSize: 26, margin: "4px 0 4px" }}>Add your build to the showcase</h2>
        <p className="lx-note" style={{ margin: 0 }}>
          Fill in your build details to generate an instant GitHub submission or PR-ready Markdown entry (
          <code>src/content/builds/{filename}</code>).
        </p>
      </div>

      <div className="bld-form-grid">
        <label className="bld-field">
          <span>Robot</span>
          <select
            value={robot}
            onChange={(e) => {
              const next = e.target.value as "roadrunner-mini" | "orion";
              setRobot(next);
              setCadRev(next === "roadrunner-mini" ? "S72" : "V2.1");
            }}
          >
            <option value="roadrunner-mini">Road Runner Mini</option>
            <option value="orion">Orion V2.1</option>
          </select>
        </label>

        <label className="bld-field">
          <span>Your name / handle</span>
          <input type="text" placeholder="e.g. @alex-robotics" value={builder} onChange={(e) => setBuilder(e.target.value)} />
        </label>

        <label className="bld-field">
          <span>City / Country</span>
          <input type="text" placeholder="e.g. Berlin, DE" value={location} onChange={(e) => setLocation(e.target.value)} />
        </label>

        <label className="bld-field">
          <span>CAD state</span>
          <input type="text" value={cadRev} onChange={(e) => setCadRev(e.target.value)} />
        </label>

        <label className="bld-field">
          <span>Build status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as "Working" | "In progress" | "Modified")}>
            <option value="Working">Working</option>
            <option value="In progress">In progress</option>
            <option value="Modified">Modified</option>
          </select>
        </label>

        <label className="bld-field">
          <span>Notable mods / filament / servos</span>
          <input type="text" value={mods} onChange={(e) => setMods(e.target.value)} />
        </label>
      </div>

      <label className="bld-field">
        <span>Short build summary</span>
        <textarea
          rows={2}
          placeholder="How did calibration, 3D printing, or test driving go?"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>

      <pre className="bld-pre" aria-label="Generated build entry Markdown">{markdownSnippet}</pre>

      <div className="lx-row">
        <button type="button" className="lx-btn" onClick={copySnippet}>
          {copied ? "Copied ✓" : "Copy Markdown entry"}
        </button>
        <a className="lx-btn is-primary" href={issueHref} target="_blank" rel="noopener">
          Open GitHub Build Submission ↗
        </a>
      </div>
    </div>
  );
}
