# Render Benchmark Harness

Browser-only benchmark page for real Voidmesh renderer scenarios. It uses
`InfiniteCanvasRenderer`, synthetic high-resolution images, and a canvas-backed
synthetic video element so it can run without manual file drops.

Interactive run:

```bash
bun run bench:render
```

Then open:

```text
http://127.0.0.1:5175/bench/render.html?autorun=1
```

The page writes JSON results into the `#results` element and sets
`document.documentElement.dataset.benchComplete = "1"` when all scenarios have
finished. It also logs a `[voidmesh-render-bench]` JSON payload to the console.

Recorded run:

```bash
bun run bench:render:record
```

For a bounded base-ref/current-tree comparison, use the A/B runner. It creates
a temporary detached worktree, reuses the current dependency install, records
both sides, prints the compact comparison, and removes the worktree:

```bash
bun run bench:render:ab -- --base main --scenario zoom-61-unique-mixed-round-trip --metric rafIntervalP95Ms
```

The scenario is required so an investigation cannot accidentally run every
benchmark. Both JSON records are retained by default in a temporary result
directory and their paths are printed for targeted `jq` analysis. Pass
`--out-dir bench/results/my-investigation` to choose a stable location.

This starts Vite, launches Chrome through the DevTools protocol, runs the full
suite, and writes:

```text
bench/results/render-bench-<timestamp>-<commit>.json
bench/results/latest.json
```

Each record includes git branch/commit/dirty state, browser and WebGPU metadata,
`immediate_address_space` support, adapter limits, and per-sample timings.
`bench/results` is for local artifacts and is ignored by git except for
`.gitkeep`.

Run one scenario:

```bash
bun run bench:render:record -- --scenario image-flowing-glass-4k-continuous
bun run bench:render:record -- --scenario multi-72-unique-cached-composition
bun run bench:render:record -- --scenario pan-61-unique-mixed-paused-videos --suite many-entity
```

Pass `--decoded-sources` when a scenario uploads images. The synthetic images are made
on a canvas, and resizing those costs very different amounts than resizing the decoded
files the app holds; the flag encodes and decodes each one first. Set `BENCH_CHROME_ARGS`
to the extra Chrome switches a machine needs, such as those that turn WebGPU on in Linux.

The 72-image scenario guards realistic high-entropy composition: every static
image owns a distinct resident texture, so it exercises many z-ordered texture
runs without relying on duplicated-source synthetic scale.

The paused mixed-media pan scenario guards the everyday external-video path:
57 unique large images and four paused videos pan continuously at fixed zoom,
with RAF cadence recorded so compositor regressions are visible.

## Overlap action-layer toggles

These opt-in scenarios lift and return six selected cards every 60 frames, with
action-layer blur and transient offsets enabled:

```bash
bun run bench:render:record -- --scenario overlap-72-action-toggle --rounds 3
bun run bench:render:record -- --scenario overlap-16-mixed-action-toggle --rounds 3
```

The stress case has six stacks of twelve unique images. The mixed-media guard
has twelve unique images and four playing external videos, with alternating
card rotations. Both use a 1280×720 canvas, RAF pacing, and GPU completion waits
after each frame. Compare `endToEndP95Ms` as the primary queue-synchronized
latency metric and `rafIntervalP95Ms` for dropped-frame cadence. Completion
waits include browser/queue overhead, so they are not GPU timestamp measurements.

Inspect individual `sampleDetails[].frameSamples[]` around frame indices modulo
120 equal to 0 or 60. Compare uploads, allocation/eviction deltas, and normal
instance-upload bytes alongside timings. Per-frame opacity-proof and occlusion-pass
deltas verify that scans are staged before measured toggles and dense scenes use
one instanced depth draw per occlusion pass. Composition layer-target bytes are
included in reported texture residency. The effect advances with real elapsed
time, so faster runs can contain more intermediate crossing frames.

See [overlap performance notes](./overlap-performance.md) for the diagnosis and
scaling limits. These new scenarios are absent from older refs; use recorded
pre-edit branch baselines for overlap comparisons and an existing scenario for
`main` A/B guards.

## Many-entity suite

The opt-in many-entity suite keeps the original core suite fast while covering
the canvas virtualization and texture-residency paths:

- 10,000 instances sharing one 1024px asset, both all-visible and culled;
- a viewport sweep across the 10,000-instance world;
- 4,096 unique thumbnail assets, both all-visible and swept through the cache;
- 2,048 identically processed instances sharing one source and processed result.
- 262,144 identically processed instances panned at overview zoom with no,
  single, half, and full selection, plus half-selection debug mode;
- the same 262,144-instance overview with half the entities translated through
  the transient selected-group drag uniform;
- the same overview with an expanding replace-mode drag selection evaluated by
  the persistent instanced shader;
- 262,144 shared-asset entities split into contiguous dithering, ASCII,
  processed, and show-original regions to guard mixed static pan plans;
- 131,072 shared-asset mixed entities zoomed from 1% to 30% and back to guard
  against rebuilding the full persistent composition plan during zoom motion;
- 131,072 shared instances with one selected entity changing shader parameters
  every frame to guard incremental texture-run and instance-buffer patches;
- 131,072 shared mixed instances with one selected entity translated through
  the transient drag uniform to guard singleton-drag batch persistence;
- a 61-source mixed image/video canvas zoomed from one detailed entity out to
  the full overview and back, both original and default-effect variants.

Run the whole suite headlessly:

```bash
bun run bench:render:record -- --suite many-entity
```

Run one large scenario without running the rest:

```bash
bun run bench:render:record -- --scenario many-10000-shared-original-all-visible
bun run bench:render:record -- --scenario many-4096-unique-thumbnails-pan
bun run bench:render:record -- --scenario many-262144-shared-processed-overview-pan-half-selected
bun run bench:render:record -- --scenario many-262144-shared-processed-overview-pan-half-selected-debug
bun run bench:render:record -- --scenario many-262144-shared-processed-overview-drag-half-selected
bun run bench:render:record -- --scenario many-262144-shared-processed-overview-drag-select
bun run bench:render:record -- --scenario many-262144-shared-mixed-static-overview-pan
bun run bench:render:record -- --scenario zoom-61-unique-mixed-round-trip
bun run bench:render:record -- --scenario zoom-61-unique-mixed-processed-round-trip
```

In the interactive page, use **Run Many Entity**, or open:

```text
http://127.0.0.1:5175/bench/render.html?suite=many-entity
```

Large-result records include more than timings. Each scenario reports:

- estimated decoded image bytes (unique assets, not entity count);
- current and peak resident GPU bytes;
- source, processed-output, processing-cache, and pooled texture counts and bytes;
- average/min/max rendered entities per frame;
- source uploads, source/processed allocations, and cache evictions.
- persistent full-scene batch rebuild count and full-scene/normal instance upload bytes.

The decoded-byte value is a deterministic RGBA estimate. GPU values come from
the renderer's own resource accounting and therefore cover persistent entity
textures and idle pooled textures, but not implementation-private browser/driver
memory.

Run the opt-in CPU benchmark for Command-A aggregation and the one-time drag
commit separately:

```bash
bun run --bun vitest bench bench/large-selection-operations.bench.ts --run
```

### Mixed-media zoom regression

The zoom scenarios model the reported interactive workspace rather than a
steady-state render loop:

- 45 unique 2048×1365 images and 16 unique 1280×720 canvas-backed videos;
- a world grid that starts with one target in detail, zooms out until all 61
  entities are visible, holds the overview, then zooms back into that target;
- three independent runs with renderer-owned entity textures cleared before
  each gesture;
- actual `requestAnimationFrame` pacing, with the GPU queue drained only after
  the gesture, so browser/GPU backpressure remains visible.

`zoom-61-unique-mixed-round-trip` uses `showOriginal: true` to isolate image LOD
and external-video composition. The `processed` variant uses the application
defaults (dithering, grain, and bloom) and therefore also measures screen-space
video processing without pausing playback or media timeline progression.

Each recorded frame contains its phase, zoom, rAF interval, renderer CPU time,
renderer setup/preparation/admission/query/encode/submit phase timings,
rendered entity count, resident bytes, texture counts, and per-frame
allocation/upload/eviction deltas. Synthetic video source drawing is excluded
from renderer timing and reported separately as `sourceUpdateMs`.

For this regression, compare `rafIntervalP95Ms` for visible stutter and
`cpuRenderP95Ms` for the same CPU duration shown by the in-app performance
overlay:

```bash
bun run bench:render:compare -- baseline.json candidate.json --metric rafIntervalP95Ms
bun run bench:render:compare -- baseline.json candidate.json --metric cpuRenderP95Ms
```

Run multiple rounds and store a median aggregate:

```bash
bun run bench:render:record -- --scenario image-flowing-glass-4k-continuous --rounds 5
```

Show the browser while recording:

```bash
bun run bench:render:record -- --headed
```

Force the uniform-buffer path when comparing immediate experiments:

```bash
bun run bench:render:record -- --scenario image-flowing-glass-4k-continuous --disable-immediates
```

Compare two recorded runs:

```bash
bun run bench:render:compare -- bench/results/baseline.json bench/results/candidate.json
```

The compare command matches scenarios by id and reports deltas for `msPerFrame`
by default. It exits non-zero when a scenario regresses by at least 10% and at
least 0.1 ms/frame.

Other useful compare modes:

```bash
bun run bench:render:compare -- baseline.json candidate.json --metric queueDrainMsPerFrame
bun run bench:render:compare -- baseline.json candidate.json --metric peakResidentBytes
bun run bench:render:compare -- baseline.json candidate.json --metric sourceUploads
bun run bench:render:compare -- baseline.json candidate.json --warn-regression 3 --fail-regression 7
bun run bench:render:compare -- baseline.json candidate.json --min-regression-ms 0.25
bun run bench:render:compare -- baseline.json candidate.json --json
```

Useful environment overrides:

```bash
BENCH_CHROME="/path/to/Google Chrome" bun run bench:render:record
BENCH_OUT_DIR=bench/results/immediates bun run bench:render:record
BENCH_HEADLESS=0 bun run bench:render:record
BENCH_DISABLE_IMMEDIATES=1 bun run bench:render:record
BENCH_SUITE=many-entity bun run bench:render:record
```

Recommended local A/B loop:

```bash
BENCH_OUT_DIR=bench/results/baseline bun run bench:render:record -- --rounds 3
BENCH_OUT_DIR=bench/results/candidate bun run bench:render:record -- --rounds 3
bun run bench:render:compare -- bench/results/baseline/latest.json bench/results/candidate/latest.json
```

Use the manual loop when baseline and candidate records already exist or need
different environments. Prefer `bench:render:ab` for same-machine Git-ref
comparisons because it standardizes worktree setup and cleanup.

Most scenarios use queue-drain batch timings through
`GPUQueue.onSubmittedWorkDone()`. The mixed-media zoom scenarios instead use
real rAF pacing and drain once after each gesture; per-frame GPU-complete timing
is intentionally omitted there because synchronizing every frame removes the
queue backpressure being measured. These are relative measurements, not exact
per-pass GPU timestamps, and are intended for A/B comparison when WebGPU
timestamp queries are unavailable.

For deterministic flowing-glass visual comparisons, open:

```text
http://127.0.0.1:5175/bench/render.html?visual=flowing-glass
```

This renders one fixed frame with `timeAutoPlay: false` and `time = 1.75`, then
sets `document.documentElement.dataset.benchVisualComplete = "1"` so browser
automation can screenshot the canvas.

## Overlap visual guard

Separately from timing, run the development benchmark page's GPU pixel check:

```js
await import("/bench/render-bench.ts").then((module) => module.validateOverlapFastPaths());
```

It compares zero-RGB fast paths with full material calculations across rotated,
transparent stacks and both toggle directions. It fails on GPU validation errors
or differences exceeding one RGBA8 channel step. See [overlap performance](./overlap-performance.md)
for main comparisons, the 8.33 ms budget, and visual checks.
