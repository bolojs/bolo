/**
 * Scoring — pure functions that turn per-cell probe results into the
 * aggregates the site renders. Kept free of DOM/browser APIs so the logic
 * is unit-testable in Node.
 *
 * Honesty rules encoded here:
 * - `unsupported` is NOT a failure. A runtime that has no equivalent
 *   capability is not "worse"; it is different. It is excluded from the
 *   denominator of the pass rate and reported on its own.
 * - `flaky` counts as *not* a clean pass, but it is also not a hard fail.
 *   It is surfaced separately and never silently folded into "pass".
 * - `error` (probe could not be evaluated) is excluded from the denominator
 *   too, because it says nothing about the runtime's capability.
 */
import type { CellStatus, ProbeRow, RuntimeId } from "../types.js";

/** Statuses that count against a runtime's capability score. */
export const FAILING_STATUSES: readonly CellStatus[] = ["fail", "partial"];

/**
 * Statuses that say nothing about the runtime's capability: the probe was
 * not evaluated, or the runtime has no equivalent feature.
 */
export const UNSCORED_STATUSES: readonly CellStatus[] = ["unsupported", "skip", "error"];

export interface RuntimeScore {
  runtime: RuntimeId;
  /** Probes where the capability was actually evaluated. */
  evaluated: number;
  pass: number;
  flaky: number;
  partial: number;
  fail: number;
  unsupported: number;
  skip: number;
  error: number;
  /**
   * Clean pass rate over *evaluated* probes, 0..1. `null` when nothing was
   * evaluated — never 0, because "no data" is not "zero percent".
   */
  passRate: number | null;
  /** Evaluated probes that did not pass cleanly (fail + partial). */
  failing: number;
}

export interface StatusCounts {
  [status: string]: number;
}

export const countStatuses = (rows: ProbeRow[], runtime: RuntimeId): StatusCounts => {
  const counts: StatusCounts = {};
  for (const row of rows) {
    const status = row.cells[runtime]?.status;
    if (!status) continue;
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return counts;
};

export const scoreRuntime = (rows: ProbeRow[], runtime: RuntimeId): RuntimeScore => {
  const counts = countStatuses(rows, runtime);
  const pass = counts.pass ?? 0;
  const flaky = counts.flaky ?? 0;
  const partial = counts.partial ?? 0;
  const fail = counts.fail ?? 0;
  const unsupported = counts.unsupported ?? 0;
  const skip = counts.skip ?? 0;
  const error = counts.error ?? 0;
  // Only probes that actually exercised the capability count.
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
    passRate: evaluated === 0 ? null : pass / evaluated,
    failing: partial + fail,
  };
};

/**
 * Per-stage breakdown for one runtime. Stages are the probe battery's
 * grouping dimension (boot, fs, install, dev-server, runtime, network,
 * lifecycle) and read better as a small grouped table than as a flat list.
 */
export interface StageScore {
  stage: string;
  evaluated: number;
  pass: number;
  failing: number;
  unsupported: number;
  passRate: number | null;
}

export const scoreStages = (rows: ProbeRow[], runtime: RuntimeId): StageScore[] => {
  const stages = new Map<string, ProbeRow[]>();
  for (const row of rows) {
    const bucket = stages.get(row.stage);
    if (bucket) bucket.push(row);
    else stages.set(row.stage, [row]);
  }
  return [...stages.entries()].map(([stage, stageRows]) => {
    const score = scoreRuntime(stageRows, runtime);
    return {
      stage,
      evaluated: score.evaluated,
      pass: score.pass,
      failing: score.failing,
      unsupported: score.unsupported,
      passRate: score.passRate,
    };
  });
};

/**
 * Probe-level deltas: for each probe, which runtimes passed it cleanly and
 * which did not. The basis for the "where each runtime can't keep up"
 * framing — derived from measurements, never hand-written.
 */
export interface ProbeDelta {
  id: string;
  name: string;
  stage: string;
  /** Runtime ids that passed (cleanly) this probe. */
  passedBy: RuntimeId[];
  /** Runtime ids that did not pass cleanly (fail, partial, flaky, unsupported). */
  notPassedBy: RuntimeId[];
}

export const computeProbeDeltas = (rows: ProbeRow[], runtimes: RuntimeId[]): ProbeDelta[] =>
  rows.map((row) => {
    const passedBy: RuntimeId[] = [];
    const notPassedBy: RuntimeId[] = [];
    for (const runtime of runtimes) {
      const status = row.cells[runtime]?.status;
      if (status === "pass") passedBy.push(runtime);
      else notPassedBy.push(runtime);
    }
    return { id: row.id, name: row.name, stage: row.stage, passedBy, notPassedBy };
  });

/**
 * The set of probes `runtime` does NOT pass cleanly but at least one other
 * runtime does — i.e. where this runtime is strictly behind, as measured.
 * This is the honest "where bolo loses" list.
 */
export const probesLostToPeers = (
  deltas: ProbeDelta[],
  runtime: RuntimeId,
): { delta: ProbeDelta; wonBy: RuntimeId[] }[] =>
  deltas
    .filter((d) => !d.passedBy.includes(runtime) && d.passedBy.length > 0)
    .map((delta) => ({ delta, wonBy: delta.passedBy }));

/** Runtimes present in rows' cells, in a stable order (by first appearance). */
export const runtimesFromRows = (rows: ProbeRow[]): RuntimeId[] => {
  const seen = new Set<RuntimeId>();
  for (const row of rows) for (const key of Object.keys(row.cells)) seen.add(key as RuntimeId);
  return [...seen];
};
