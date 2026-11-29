/**
 * Report assembly — merges per-runtime rows into the shared meta/columns/rows
 * schema used by the compat site, so the frontend rendering path can be
 * reusable.
 *
 * `buildReport` is pure: every environment-dependent value (timestamp, user
 * agent, isolation flag) is injected, so the assembly is unit-testable.
 */
import type { ParityReport, ProbeRow, RuntimeId } from "./types.js";
import type { RuntimeRunResult } from "./runner.js";
import uxMatrix from "./ux-matrix.json" with { type: "json" };

export const RUNTIME_LABELS: Record<RuntimeId, { label: string; version: string }> = {
  bolo: { label: "bolo (@bolojs/runtime)", version: "0.3.0" },
  webcontainer: { label: "WebContainers (@webcontainer/api)", version: "1.6.4" },
  almostnode: { label: "almostnode", version: "0.2.14" },
};

export interface ReportEnv {
  generatedAt: string;
  userAgent: string;
  crossOriginIsolated: boolean;
  harness?: string;
}

/**
 * Merges per-runtime probe rows into one report: one row per probe, one
 * cell per runtime. Probe order follows the first runtime that ran it, so
 * the report order is stable across runs.
 */
export const mergeRows = (runs: RuntimeRunResult[]): ProbeRow[] => {
  const merged = new Map<string, ProbeRow>();
  for (const run of runs) {
    for (const row of run.rows) {
      const existing = merged.get(row.id);
      if (existing) {
        existing.cells[run.id] = row.cells[run.id];
      } else {
        merged.set(row.id, { ...row, cells: { ...row.cells } });
      }
    }
  }
  return [...merged.values()];
};

export const buildReport = (runs: RuntimeRunResult[], env: ReportEnv): ParityReport => {
  const byRuntime = new Map(runs.map((r) => [r.id, r]));
  return {
    meta: {
      generatedAt: env.generatedAt,
      harness: env.harness ?? "@bolojs/parity-harness 0.1.0",
      userAgent: env.userAgent,
      crossOriginIsolated: env.crossOriginIsolated,
    },
    columns: (Object.keys(RUNTIME_LABELS) as RuntimeId[]).map((key) => ({
      key,
      label: RUNTIME_LABELS[key].label,
      version: RUNTIME_LABELS[key].version,
      measured: byRuntime.has(key),
    })),
    rows: mergeRows(runs),
    timings: Object.fromEntries(runs.map((r) => [r.id, r.timings])) as ParityReport["timings"],
  };
};

/** Reads the browser environment a report is generated in. */
export const browserEnv = (): ReportEnv => ({
  generatedAt: new Date().toISOString(),
  userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "unknown",
  crossOriginIsolated: typeof crossOriginIsolated !== "undefined" && crossOriginIsolated === true,
});

export const uxMatrixData = uxMatrix;
