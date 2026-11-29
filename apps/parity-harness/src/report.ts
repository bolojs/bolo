/**
 * Report assembly — merges per-runtime rows into the shared meta/columns/rows
 * schema used by the compat site, so the frontend rendering path is reusable.
 */
import type { ParityReport, ProbeRow, RuntimeId } from "./types.js";
import type { RuntimeRunResult } from "./runner.js";
import uxMatrix from "./ux-matrix.json" with { type: "json" };

const RUNTIME_LABELS: Record<RuntimeId, { label: string; version: string }> = {
  bolo: { label: "bolo (@bolojs/runtime)", version: "0.3.0" },
  webcontainer: { label: "WebContainers (@webcontainer/api)", version: "1.6.4" },
  almostnode: { label: "almostnode", version: "0.2.14" },
};

export const buildReport = (runs: RuntimeRunResult[]): ParityReport => {
  const byRuntime = new Map(runs.map((r) => [r.id, r]));
  // Merge rows by probe id so every runtime contributes its own cell.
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
  return {
    meta: {
      generatedAt: new Date().toISOString(),
      harness: "@bolojs/parity-harness 0.1.0",
      userAgent: navigator.userAgent,
      crossOriginIsolated: typeof crossOriginIsolated !== "undefined" && crossOriginIsolated,
    },
    columns: (Object.keys(RUNTIME_LABELS) as RuntimeId[]).map((key) => ({
      key,
      label: RUNTIME_LABELS[key].label,
      version: RUNTIME_LABELS[key].version,
      measured: byRuntime.has(key),
    })),
    rows: [...merged.values()],
    timings: Object.fromEntries(runs.map((r) => [r.id, r.timings])) as ParityReport["timings"],
  };
};

export const uxMatrixData = uxMatrix;
