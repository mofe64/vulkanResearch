# Vulkan Research site

Astro static site. Pages are plain HTML; JavaScript loads only where something is interactive.

```sh
npm install
npm run dev       # http://localhost:4321, drafts visible
npm run build     # static site in dist/, deploy to any static host
npm run preview   # serve dist/ locally
```

## Verification and robot data

Use Node.js 22.12 or newer and npm 9.6.5 or newer. After `npm ci`, run
`npm run verify:regressions` with just this repository. It checks the power paths against the
assembly model, Orion JSON and JSONL captures, Road Runner log verdicts, and the missing-source failure.

`npm run verify:all` also runs the controller and log comparisons with Python, four MuJoCo-WASM
scenarios, Astro diagnostics and the static build. For the Python comparisons, set `ROADRUNNER_REPO`
to the Road Runner Mini v1 checkout. Its `rl/.venv/bin/python` needs NumPy and MuJoCo. Use
`RR_PYTHON` to select another interpreter. The default is `python3` if that virtual environment is absent.
`npm run verify:doctor` compares the two sample logs and four synthetic logs with `rl/buzz_report.py`
at the precision printed by Python. It checks the main and rocking verdicts separately.

For a source-to-web sync, point the variables below at the local checkouts and tools.
The Road Runner checkout also needs the S72 STEP file under `cad/biped_v02/`.

```sh
export ROADRUNNER_REPO="$HOME/dev/roadrunner/roadrunner_mini/v1"
export ORION_REPO="$HOME/dev/cardinal/orionProject/orion"
export CAD_PYTHON="$HOME/dev/cardinal/orionProject/orionV2CAD/.cad-venv/bin/python"
npm run sync:check
npm run sync:robots
```

`sync:check` is read-only and fails for missing sources, changed inputs, stale artifacts or a changed
manifest. `sync:robots` rebuilds affected groups, runs the comparisons and updates the recorded hashes
only after verification. For CAD builds, `CAD_PYTHON` needs NumPy and OpenCascade (`OCP`). Set
`GLTFPACK` to an installed binary to use it instead of `npx -y gltfpack`. Orion builds require Rust,
Cargo and the `wasm32-wasip1` target. Add `-- --force` to rebuild everything. Add `-- --manifest-only`
to refresh measurements only when the generated files and their build inputs still match.

## Writing a post

Add a file under `src/content/posts/<project>/`, named `YYYY-MM-DD-short-title.md`:

```md
---
title: "Giving Orion a Voice - How Our Robot Listens and Speaks"
date: 2026-09-16
type: article          # article | paper | release | milestone | update
project: orion         # optional: must match a file in src/content/projects/
area: physical-ai      # optional: physical-ai | local-ai | llm-evals | lab (used when project is omitted)
summary: "One or two sentences for lists and link previews."
tags: [AI, Robotics]   # optional
draft: true            # optional: visible in `npm run dev`, left out of builds
---

Body in Markdown.
```

Projects in `src/content/projects/` set `area` (`physical-ai`, `local-ai`, or `llm-evals`) and may include AI artifact lists under `resources` (`weights`, `datasets`, `papers`, `demos`) alongside hardware fields (`cad`, `bom`, `guide`). Non-hardware projects omit `model` and set `videoLabel` (e.g. `"Live demo"`) if they include a clip.

It appears automatically on the project timeline, the project page and the log.
The build fails with a clear message if a field is missing or misspelled.

### From Obsidian

Copy the note's body under the front matter above and keep Obsidian syntax as it is.
`src/lib/remark-obsidian.mjs` converts it at build time:

| In the note | On the site |
| --- | --- |
| `> [!hint] Title` callouts | a boxed aside |
| `![[episode.m4a]]` | an audio player for `public/audio/episode.m4a` |
| `![[image.png]]` | an image from `public/media/image.png` |
| `[[Other note]]`, `[[Other note\|label]]` | a link to the post with that title |
| ```` ```mermaid ```` blocks | a diagram (Mermaid loads only on pages that have one) |

Large media (podcasts, video) should not be committed: git keeps every version forever and the site host serves
the bandwidth. Host it on object storage (e.g. Cloudflare R2) and link to it instead.

### Interactive explainers

Use `.mdx` instead of `.md`, then import a React component from `src/explainers/` and give it a `client:` directive:

```mdx
import TwoLinkIK from "../../../explainers/TwoLinkIK.tsx";

<TwoLinkIK client:visible l1={120} l2={90} />
```

`client:visible` downloads React and the component only when the reader scrolls to it.
Fenced code blocks are syntax-highlighted at build time (Shiki, no client JS).

## 3D robot models

Orion (currently the V2.1 CAD) is built from the Fusion component STEP exports (assembly coordinates) in
`~/dev/cardinal/orionProject/orionV2Build/step/`. Parts are matched by part number (`OR21-10-...` and
`10 ...` both work), and the joint pivots are measured from the part 22 horn caps. To refresh it after a CAD change:

```sh
CAD=~/dev/cardinal/orionProject
# 1. tessellate every STEP part (0.15 mm) into one glTF, mm Z-up -> m Y-up, parts grouped under
#    shoulder -> elbow -> wrist joint nodes; the optional last argument sets the pose in degrees
$CAD/orionV2CAD/.cad-venv/bin/python scripts/step2glb.py $CAD/orionV2Build/step /tmp/orion-v2-raw.glb shoulder=-20,elbow=65,wrist=-30 --hardware scripts/orion-hardware.json
# 2. compress (meshopt): ~2.9 MB -> ~0.4 MB; -kn keeps the joint and part nodes
npx gltfpack -i /tmp/orion-v2-raw.glb -o public/models/orion-v2.glb -cc -kn
# 3. with `npm run preview` running, re-capture the poster shown while the model loads / without WebGL
node scripts/model-poster.mjs http://localhost:4321/projects/orion/ public/art/orion-v2-poster.png
```

Road Runner Mini comes from its single assembly STEP (`~/dev/roadrunner/roadrunner_mini/v1/cad/biped_v02/`,
mm, +X forward, +Z up). The script drops the `keepout_` boxes, names printed parts by part number (`RR1-09l-hub-L`)
and merges each bought component into one `HW-` mesh:

```sh
RR=~/dev/roadrunner/roadrunner_mini/v1
$CAD/orionV2CAD/.cad-venv/bin/python scripts/roadrunner2glb.py $RR/cad/biped_v02/biped_v02_S72.step /tmp/rr-raw.glb
npx gltfpack -i /tmp/rr-raw.glb -o public/models/roadrunner-mini-v1.glb -cc -kn   # ~6.5 MB -> ~1.0 MB
node scripts/model-poster.mjs http://localhost:4321/projects/roadrunner-mini/ public/art/roadrunner-mini-v1-poster.png
# the STL and 3MF plate zips on its Resources tab
python3 scripts/roadrunner-downloads.py $RR
```

A project uses a model through `model:` and `art:` (the poster) in its file in `src/content/projects/`.
Models render in an "ink" style (white surfaces, dark crease lines) to match the drawings; pass `look="shaded"`
to `<RobotViewer>` for the CAD colours. A viewer can also go into an MDX article:

```mdx
import RobotViewer from "../../../components/RobotViewer.astro";

<RobotViewer model="/models/orion-v2.glb" art="/art/orion-v2-poster.png" alt="Orion V2" />
```

## Learn lessons

A project's Learn tab lists its lessons, and each lesson is a page at `/projects/<project>/learn/<lesson>/`.

- `src/content/learn/<project>/<lesson>.mdx`: one lesson. The front matter's `title` is the question it answers;
  `status: planned` lists a lesson without a page yet.
- `src/content/concepts/<id>.md`: the shared glossary. `<Term id="servo">servos</Term>` in a lesson shows its sentence.
- `src/components/learn/`: `<Section>` (one idea: a `##` question and text, plus an explainer in `slot="stage"`),
  `<Term>`, `<Fact>`, `<UnderTheHood>` and `<Predict>`.
- `src/explainers/kit/`: the reusable parts of explainers (the 3D lamp, playback and its scrubber, charts, and the
  bridge to Orion's motion compiler). `src/explainers/orion/` holds Orion's explainers.

Orion's motion exercises run Orion's own trajectory compiler (`orion-trajectory`) in the reader's browser, compiled to
WebAssembly from Orion's unchanged source. After motion files or the motion code change in the Orion repository,
refresh the compiler, lesson data and sync record.

```sh
rustup target add wasm32-wasip1   # once
npm run sync:robots
```

The "asked vs actual" chart comes from a servo tracking capture:
`node scripts/servo-tracking-sample.mjs <capture.jsonl> > src/data/orion/servo-tracking.json`.

## Hero slideshow

`src/components/Hero.astro` inlines the animated drawings from `src/assets/hero/` and plays each one for exactly
one animation cycle before crossfading to the next. It waits on `element.getAnimations()`, so there are no
hand-tuned timers: change a drawing's animation length and the slideshow follows.

The animated copies are generated by `node scripts/animate-hero.mjs` from the design bundle.

Rules for a hero drawing:
- Animations are CSS inside the SVG, scoped under `[data-playing]`, with a finite iteration count, and ideally
  start and end on the drawn pose.
- Give classes and `@keyframes` a unique prefix per drawing (e.g. `hk-` for Kestrel): inline SVGs share the page's CSS.
- `wide` slides are 1200×800 and keep the left ~550 px clear for the headline; `spot` slides are 600×450.

Visitors with "reduce motion" turned on see static drawings and switch with the dots. The Pause button is there for
everyone else (WCAG 2.2.2: anything moving for more than 5 s needs a way to pause it).

## Layout

- `src/content/` — projects and posts (the content)
- `src/content.config.ts` — the schema every content file is checked against
- `src/lib/content.ts` — queries, date formatting, timeline geometry
- `src/components/` — Hero, Timeline, ProjectSpread, RobotViewer, PostList
- `src/explainers/` — React components for articles
- `public/art/` — drawings and model posters; `public/models/` — `.glb` files
- `scripts/` — hero animation, STEP → glTF conversion, model poster capture
- `../vulkan-research-hero-illustration/` — the original Claude Design handoff, for reference
# vulkanResearch

## Assembly guides

`src/pages/projects/orion/assembly.astro` is Orion's build guide. Each `<AssemblyStep>` lists the printed parts in
place by the end of that step (`parts`) and the ones it adds (`focus`, drawn orange). Parts are named by their CAD
part number (`"01"`, `"04b"`, `"22"`). On wide screens a sticky 3D view (`AssemblyViewer.astro`) follows the step
being read; on phones each step shows a still picture instead. After changing the model or a step's parts, re-render
the stills with `npm run dev` running:

```sh
node scripts/assembly-stills.mjs http://localhost:4321/projects/orion/assembly/ public/guides/orion
node scripts/assembly-stills.mjs http://localhost:4321/projects/roadrunner-mini/assembly/ public/guides/roadrunner-mini
```

Road Runner Mini's guide (`src/pages/projects/roadrunner-mini/assembly.astro`) works the same way. Its printed parts
are numbered `01`–`13` with `l`/`r` for left and right copies (`"09l"`), and its bought parts use their model names
(`"hipfl"`, `"wheelservol"`, `"adapter1"`). Side-mounted steps can use `view="left"` or `view="right"`.
