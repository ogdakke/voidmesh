/**
 * Benches the Blood renderer (`apps/blood`) against the app's on one machine: every scenario runs
 * on each variant in turn, in a fresh browser, and the order rotates between rounds so that heat
 * and clock ramps don't favor one.
 *
 *   bun run scripts/blood-bench.ts --out bench/results/blood --rounds 3 --scenarios a,b
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const PORT = 5175;
const PAGE = `http://127.0.0.1:${PORT}/bench/render.html`;
const RUN_TIMEOUT_MS = 120_000;

/** `blood16f` stores outputs in the app's half-float format, to tell format from code. */
const VARIANTS: Record<string, string> = {
  web: "",
  blood: "&renderer=blood",
  blood16f: "&renderer=blood&outputFormat=rgba16float",
};

const METRICS = [
  "cpuRenderMedianMs",
  "cpuRenderP95Ms",
  "msPerFrame",
  "queueDrainMedianMs",
  "endToEndP95Ms",
  "peakResidentBytes",
] as const;

const COUNTERS = [
  "renderedEntitiesPerFrame",
  "processedTextureAllocations",
  "sourceUploads",
  "evictions",
] as const;

interface Run {
  variant: string;
  scenario: string;
  round: number;
  metrics: Record<string, number>;
  error?: string;
}

const { values: options } = parseArgs({
  options: {
    out: { type: "string", default: "bench/results/blood" },
    rounds: { type: "string", default: "3" },
    scenarios: { type: "string" },
    variants: { type: "string", default: Object.keys(VARIANTS).join(",") },
    "video-url": { type: "string" },
    /** `decoded` images come from files, as the app's do; `canvas` ones may stay on the GPU. */
    sources: { type: "string", default: "decoded" },
  },
});
if (!options.scenarios) throw new Error("--scenarios is required: comma-separated scenario ids");
const scenarios = options.scenarios.split(",");
const variants = options.variants.split(",");
const runs: Run[] = [];

await mkdir(options.out, { recursive: true });
const vite = Bun.spawn(
  ["bun", "run", "vite", "dev", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
  { stdout: "ignore", stderr: "inherit" },
);
try {
  await waitForPage();
  for (const scenario of scenarios) {
    for (let round = 0; round < Number(options.rounds); round += 1) {
      for (let turn = 0; turn < variants.length; turn += 1) {
        const run = await record(variants[(turn + round) % variants.length]!, scenario, round);
        runs.push(run);
        console.log(JSON.stringify(run));
      }
    }
    await writeFile(join(options.out, "runs.json"), JSON.stringify(runs, null, 2));
  }
} finally {
  vite.kill();
}
await writeFile(join(options.out, "summary.md"), summarize());
console.log(summarize());

async function waitForPage(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (
      await fetch(PAGE).then(
        ({ ok }) => ok,
        () => false,
      )
    )
      return;
    await Bun.sleep(500);
  }
  throw new Error(`Vite did not serve ${PAGE}`);
}

async function record(variant: string, scenario: string, round: number): Promise<Run> {
  const out = join(options.out, `${scenario}-${variant}-${round}`);
  const query = VARIANTS[variant];
  if (query === undefined) throw new Error(`Unknown variant ${variant}`);
  const child = Bun.spawn(
    [
      ...[
        "bun",
        "run",
        "scripts/render-bench-record.ts",
        "--url",
        `${PAGE}?sources=${options.sources}${query}`,
      ],
      ...["--scenario", scenario, "--out-dir", out],
      ...(options["video-url"] ? ["--video-url", options["video-url"]] : []),
    ],
    { stdout: "pipe", stderr: "pipe", timeout: RUN_TIMEOUT_MS },
  );
  const [code, , stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) {
    const error = `exit ${code}: ${stderr.slice(-600)}`;
    return { variant, scenario, round, metrics: {}, error };
  }
  const { results } = JSON.parse(await readFile(join(out, "latest.json"), "utf8"));
  const [result] = results;
  const metrics: Record<string, number> = {};
  for (const name of METRICS) metrics[name] = result[name];
  for (const name of COUNTERS) metrics[name] = result.activity[name];
  return { variant, scenario, round, metrics };
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

/** Medians of the rounds, with their range. */
function summarize(): string {
  const names = [...METRICS, ...COUNTERS];
  const lines = [
    `| scenario | variant | ${names.join(" | ")} |`,
    `|${" --- |".repeat(names.length + 2)}`,
  ];
  for (const scenario of scenarios) {
    for (const variant of variants) {
      const done = runs.filter(
        (run) => run.scenario === scenario && run.variant === variant && !run.error,
      );
      const cells = names.map((name) => {
        const values = done.map(({ metrics }) => metrics[name] ?? Number.NaN);
        if (values.length === 0) return "failed";
        if (name === "peakResidentBytes") return `${(median(values) / 1e6).toFixed(1)} MB`;
        const [low, high] = [Math.min(...values), Math.max(...values)];
        return low === high
          ? String(low)
          : `${median(values).toFixed(3)} (${low.toFixed(3)}–${high.toFixed(3)})`;
      });
      lines.push(`| ${scenario} | ${variant} | ${cells.join(" | ")} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}
