/**
 * Builds the comparative parity data the /compat page renders.
 *
 * Source of truth: the parity harness's committed results snapshot
 * (`apps/parity-harness/results/latest.json`) — the same
 * "harness writes a JSON, the site builds from it" pattern the compat
 * harness uses for the package matrix. The nightly compatibility workflow
 * refreshes the snapshot headlessly; local refreshes use the same
 * `bin/run.js --out` command.
 *
 * The UX tradeoff matrix is read straight from the harness so there is one
 * copy of it in the repo.
 *
 * Honesty rules encoded here:
 * - Nothing is interpolated. A runtime with no cell for a probe stays
 *   "not measured" and is excluded from every rate.
 * - `unsupported` is not a failure: it is excluded from the denominator and
 *   reported on its own.
 * - `flaky` is not a clean pass and is never folded into one.
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const siteRoot = join(__dirname, "..", "..");
const harnessDir = join(siteRoot, "..", "parity-harness");
const resultsDir = join(harnessDir, "results");
const outDir = join(__dirname, "..", "src", "data");
const outFile = join(outDir, "parity.json");

const resultsFile = join(resultsDir, "latest.json");
const uxFile = join(harnessDir, "src", "ux-matrix.json");

if (!existsSync(resultsFile)) {
  console.error(
    `Missing ${resultsFile}. Run the parity battery headless first:\n` +
      `  node apps/parity-harness/bin/run.js --out apps/parity-harness/results/latest.json`,
  );
  process.exit(1);
}

const report = JSON.parse(readFileSync(resultsFile, "utf8"));
const uxMatrix = JSON.parse(readFileSync(uxFile, "utf8"));

const columns = report.columns ?? [];
const rows = report.rows ?? [];
const measured = columns.filter((c) => c.measured).map((c) => c.key);

/** Statuses that say nothing about the runtime's capability. */
const UNSCORED = new Set(["unsupported", "skip", "error"]);

const scoreRuntime = (runtime) => {
  const counts = {};
  for (const row of rows) {
    const status = row.cells?.[runtime]?.status;
    if (!status) continue;
    counts[status] = (counts[status] ?? 0) + 1;
  }
  const pass = counts.pass ?? 0;
  const flaky = counts.flaky ?? 0;
  const partial = counts.partial ?? 0;
  const fail = counts.fail ?? 0;
  const unsupported = counts.unsupported ?? 0;
  const skip = counts.skip ?? 0;
  const error = counts.error ?? 0;
  const evaluated = pass + flaky + partial + fail;
  return {
    runtime,
    evaluated,
    pass,
    flaky,
    partial,
    fail,
    unsupported,
    skip,
    error,
    failing: partial + fail,
    // null when nothing was evaluated — "no data" is not "zero percent".
    passRate: evaluated === 0 ? null : Math.round((pass / evaluated) * 100),
  };
};

/** Per-stage breakdown, ordered by the battery's own stage order. */
const STAGE_ORDER = ["boot", "fs", "install", "dev-server", "runtime", "network", "lifecycle"];

const scoreStages = (runtime) => {
  const byStage = new Map();
  for (const row of rows) {
    if (!row.cells?.[runtime]) continue;
    if (!byStage.has(row.stage)) byStage.set(row.stage, []);
    byStage.get(row.stage).push(row);
  }
  const stages = [...byStage.keys()].sort(
    (a, b) => STAGE_ORDER.indexOf(a) - STAGE_ORDER.indexOf(b),
  );
  return stages.map((stage) => {
    const stageRows = byStage.get(stage);
    const counts = {};
    for (const row of stageRows) {
      const status = row.cells[runtime].status;
      counts[status] = (counts[status] ?? 0) + 1;
    }
    const pass = counts.pass ?? 0;
    const flaky = counts.flaky ?? 0;
    const partial = counts.partial ?? 0;
    const fail = counts.fail ?? 0;
    const evaluated = pass + flaky + partial + fail;
    return {
      stage,
      evaluated,
      pass,
      flaky,
      failing: partial + fail,
      unsupported: counts.unsupported ?? 0,
      passRate: evaluated === 0 ? null : Math.round((pass / evaluated) * 100),
    };
  });
};

/**
 * Timing comparisons. Only probes measured for every runtime are compared —
 * a missing measurement is never treated as "fast".
 */
const timingMetrics = () => {
  const metrics = [];
  // Boot time.
  const bootValues = {};
  for (const col of columns) {
    const t = report.timings?.[col.key]?.bootMs;
    if (typeof t === "number") bootValues[col.key] = t;
  }
  if (Object.keys(bootValues).length) {
    metrics.push({ id: "boot", label: "Cold boot to interactive", values: bootValues });
  }
  // Per-probe timings that every measured runtime reported.
  for (const row of rows) {
    const values = {};
    for (const col of columns) {
      const d = row.cells?.[col.key]?.durationMs;
      if (typeof d === "number") values[col.key] = d;
    }
    if (Object.keys(values).length < 2) continue;
    // Not a fair race unless every timed runtime passed cleanly: an
    // unsupported probe that "finished" in 0ms is not a benchmark.
    const statuses = Object.keys(values).map((k) => row.cells?.[k]?.status);
    if (!statuses.every((s) => s === "pass")) continue;
    // Dev-server rows carry a serverMode because some runtimes prestart the
    // server at boot while others spawn it from `npm run dev`. Different
    // modes measure different things; never rank them against each other.
    const serverModes = new Set(
      Object.keys(values)
        .map((k) => row.cells?.[k]?.data?.serverMode)
        .filter((mode) => typeof mode === "string"),
    );
    if (serverModes.size > 1) continue;
    metrics.push({
      id: row.id,
      label: row.name,
      probe: row.id,
      values,
    });
  }
  for (const metric of metrics) {
    const entries = Object.entries(metric.values);
    if (entries.length < 2) {
      metric.winner = null;
      metric.fastest = null;
      metric.slowest = null;
      continue;
    }
    const sorted = [...entries].sort((a, b) => a[1] - b[1]);
    metric.winner = sorted[0][0];
    metric.fastest = sorted[0][1];
    metric.slowest = sorted[sorted.length - 1][1];
  }
  return metrics;
};

/**
 * Probe-level comparison: for each probe, which runtimes passed it cleanly.
 * Used for the adversarial framing ("where we lose") — derived from the
 * measurement, never hand-written.
 */
const deltas = rows.map((row) => {
  const passedBy = [];
  const notPassedBy = [];
  for (const col of columns) {
    const status = row.cells?.[col.key]?.status;
    if (status === "pass") passedBy.push(col.key);
    else notPassedBy.push(col.key);
  }
  return { id: row.id, name: row.name, stage: row.stage, passedBy, notPassedBy };
});

const lostToPeers = (runtime) =>
  deltas
    .filter((d) => !d.passedBy.includes(runtime) && d.passedBy.length > 0)
    .map((d) => ({ id: d.id, name: d.name, stage: d.stage, wonBy: d.passedBy }));

const wonOverPeers = (runtime) =>
  deltas
    .filter((d) => d.passedBy.includes(runtime) && d.notPassedBy.length > 0)
    .map((d) => ({ id: d.id, name: d.name, stage: d.stage, beat: d.notPassedBy }));

const scores = measured.map(scoreRuntime);
const stageScores = Object.fromEntries(measured.map((r) => [r, scoreStages(r)]));
const metrics = timingMetrics();

const output = {
  meta: {
    generatedAt: report.meta?.generatedAt ?? null,
    source: "apps/parity-harness/results/latest.json",
    harness: report.meta?.harness ?? null,
    userAgent: report.meta?.userAgent ?? null,
    crossOriginIsolated: report.meta?.crossOriginIsolated ?? null,
    probeCount: rows.length,
    runtimeCount: measured.length,
  },
  columns,
  rows: rows.map((row) => ({
    id: row.id,
    name: row.name,
    stage: row.stage,
    description: row.description,
    cells: row.cells,
  })),
  scores,
  stageScores,
  timingMetrics: metrics,
  deltas,
  comparison: {
    bolo: {
      lostTo: lostToPeers("bolo"),
      wonOver: wonOverPeers("bolo"),
    },
    webcontainer: {
      lostTo: lostToPeers("webcontainer"),
      wonOver: wonOverPeers("webcontainer"),
    },
    almostnode: {
      lostTo: lostToPeers("almostnode"),
      wonOver: wonOverPeers("almostnode"),
    },
  },
  ux: uxMatrix,
};

mkdirSync(outDir, { recursive: true });
const tmp = `${outFile}.tmp`;
writeFileSync(tmp, `${JSON.stringify(output, null, 2)}\n`);
renameSync(tmp, outFile);
console.log(`Wrote ${outFile}`);
