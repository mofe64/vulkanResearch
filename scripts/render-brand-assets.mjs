#!/usr/bin/env node
/**
 * Regenerate Vulkan Research Open Graph card and social banners from the canonical
 * vector brand assets (logo mark, outlined lockup, smith line art, evalboard line art).
 *
 * Outputs:
 *   - webapp/public/og.png (1200×630)
 *   - assets/banners/banner-x-smith.png (1500×500) + @2x (3000×1000)
 *   - assets/banners/banner-linkedin-ai.png (1584×396) + @2x (3168×792)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBAPP = path.resolve(__dirname, "..");
const ROOT = path.resolve(WEBAPP, "..");
const ASSETS = path.join(ROOT, "assets");
const BANNERS = path.join(ASSETS, "banners");

const RSVG = fs.existsSync("/opt/homebrew/bin/rsvg-convert")
  ? "/opt/homebrew/bin/rsvg-convert"
  : "rsvg-convert";

/** Strip outer <svg>, metadata, c2pa, title, and style; prefix internal ids to avoid collisions. */
function extractSvgParts(svgPath, prefix) {
  let raw = fs.readFileSync(svgPath, "utf8");
  raw = raw
    .replace(/<metadata>[\s\S]*?<\/metadata>/g, "")
    .replace(/<title>[\s\S]*?<\/title>/g, "")
    .replace(/<style>[\s\S]*?<\/style>/g, "")
    .replace(/\sxmlns:c2pa="[^"]*"/g, "")
    .replace(/\sid="([^"]+)"/g, ` id="${prefix}$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${prefix}$1)`)
    .replace(/href="#([^"]+)"/g, `href="#${prefix}$1"`);

  const match = raw.match(/<svg[^>]*>([\s\S]*)<\/svg>/);
  if (!match) throw new Error(`Could not parse SVG body in ${svgPath}`);
  let inner = match[1];

  let defs = "";
  inner = inner.replace(/<defs>([\s\S]*?)<\/defs>/g, (_, d) => {
    defs += d;
    return "";
  });

  return { defs, body: inner };
}

function renderPng(svgContent, outPath, width, height, tmpDir, name) {
  const svgFile = path.join(tmpDir, `${name}.svg`);
  fs.writeFileSync(svgFile, svgContent, "utf8");
  execFileSync(
    RSVG,
    ["-b", "#ffffff", "-w", String(width), "-h", String(height), svgFile, "-o", outPath],
    { stdio: "inherit" },
  );
  console.log(`wrote ${path.relative(ROOT, outPath)} (${width}×${height})`);
}

const mark = extractSvgParts(path.join(ASSETS, "logo-mark.svg"), "mk-");
const lockup = extractSvgParts(path.join(ASSETS, "logo-lockup.svg"), "lk-");
const smith = extractSvgParts(path.join(WEBAPP, "src/assets/hero/smith.svg"), "sm-");
const evalboard = extractSvgParts(path.join(WEBAPP, "src/assets/hero/evalboard.svg"), "eb-");

// Make sparks visible in the static smith illustration (original CSS fades them during animation).
const smithBody = smith.body.replace('class="hs-sparks"', 'class="hs-sparks" opacity="1"');
// Make the blue token stream visible in static evalboard renders.
const evalBody = evalboard.body.replace('class="he-token"', 'class="he-token" opacity="1"');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vulkan-brand-"));
fs.mkdirSync(BANNERS, { recursive: true });

try {
  // 1. Open Graph card — 1200×630
  // Smith drawing bbox: x ~548..1042, y ~336..713 (494×377)
  // Scale 0.88 -> 435×332; place at x ~670, y ~165
  const ogSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <defs>${mark.defs}${smith.defs}</defs>
  <rect width="1200" height="630" fill="#ffffff"/>
  <g transform="translate(80 68) scale(1.18)">${mark.body}</g>
  <text x="80" y="168" font-family="'Lucida Grande', 'Helvetica Neue', Arial, sans-serif" font-size="18" letter-spacing="4" fill="#767676">INDEPENDENT AI LAB</text>
  <text x="80" y="258" font-family="Georgia, 'Times New Roman', serif" font-size="88" fill="#333333">Vulkan</text>
  <text x="80" y="346" font-family="Georgia, 'Times New Roman', serif" font-size="88" fill="#333333">Research</text>
  <text x="80" y="408" font-family="'Lucida Grande', 'Helvetica Neue', Arial, sans-serif" font-size="27" fill="#555555">AI research, built in the open.</text>
  <text x="80" y="446" font-family="'Lucida Grande', 'Helvetica Neue', Arial, sans-serif" font-size="18" fill="#767676">Physical AI  ·  Edge &amp; Local Models  ·  LLM Evals</text>
  <text x="80" y="514" font-family="'Lucida Grande', 'Helvetica Neue', Arial, sans-serif" font-size="21" fill="#2266BB">vulkanresearch.com</text>
  <g transform="translate(198 -140) scale(0.90)">${smithBody}</g>
  <rect x="0" y="616" width="1200" height="14" fill="#D0592A"/>
</svg>`;
  renderPng(ogSvg, path.join(WEBAPP, "public/og.png"), 1200, 630, tmpDir, "og");

  // 2. X / Twitter header — 1500×500 (and @2x)
  // Bottom-left kept clear for profile avatar.
  const xSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1500 500" width="1500" height="500">
  <defs>${lockup.defs}${smith.defs}</defs>
  <rect width="1500" height="500" fill="#ffffff"/>
  <g transform="translate(96 54) scale(1.0)">${lockup.body}</g>
  <text x="96" y="206" font-family="Georgia, 'Times New Roman', serif" font-size="76" letter-spacing="-0.8" fill="#333333">AI research,</text>
  <text x="96" y="286" font-family="Georgia, 'Times New Roman', serif" font-size="76" letter-spacing="-0.8" fill="#333333">built in the open.</text>
  <text x="96" y="338" font-family="'Lucida Grande', 'Helvetica Neue', Arial, sans-serif" font-size="18" fill="#666666">Physical AI  ·  Edge &amp; Local Models  ·  LLM Evals  ·  vulkanresearch.com</text>
  <g transform="translate(302 -280) scale(1.04)">${smithBody}</g>
</svg>`;
  renderPng(xSvg, path.join(BANNERS, "banner-x-smith.png"), 1500, 500, tmpDir, "x-smith");
  renderPng(xSvg, path.join(BANNERS, "banner-x-smith@2x.png"), 3000, 1000, tmpDir, "x-smith-2x");

  // 3. LinkedIn banner — 1584×396 (and @2x)
  // Left ~420px kept clear for profile photo overlay; lockup + headline sit center-left,
  // evalboard (GPU + game eval grid) sits on the right.
  const liSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1584 396" width="1584" height="396">
  <defs>${lockup.defs}${evalboard.defs}</defs>
  <rect width="1584" height="396" fill="#ffffff"/>
  <g transform="translate(420 50) scale(0.82)">${lockup.body}</g>
  <text x="420" y="178" font-family="Georgia, 'Times New Roman', serif" font-size="60" letter-spacing="-0.6" fill="#333333">AI research,</text>
  <text x="420" y="242" font-family="Georgia, 'Times New Roman', serif" font-size="60" letter-spacing="-0.6" fill="#333333">built in the open.</text>
  <text x="420" y="288" font-family="'Lucida Grande', 'Helvetica Neue', Arial, sans-serif" font-size="16" fill="#666666">Physical AI  ·  Edge &amp; Local Models  ·  LLM Evals</text>
  <text x="420" y="316" font-family="'Lucida Grande', 'Helvetica Neue', Arial, sans-serif" font-size="15" fill="#2266BB">vulkanresearch.com</text>
  <g transform="translate(950 -52) scale(1.06)">${evalBody}</g>
</svg>`;
  renderPng(liSvg, path.join(BANNERS, "banner-linkedin-ai.png"), 1584, 396, tmpDir, "li-ai");
  renderPng(liSvg, path.join(BANNERS, "banner-linkedin-ai@2x.png"), 3168, 792, tmpDir, "li-ai-2x");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
