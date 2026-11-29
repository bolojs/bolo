import { describe, it, expect } from "vitest";
import { buildReport, mergeRows, RUNTIME_LABELS } from "./report.js";
import type { RuntimeRunResult } from "./runner.js";
import type { ProbeRow } from "./types.js";

const run = (id: string, probeIds: string[]): RuntimeRunResult => ({
  id: id as RuntimeRunResult["id"],
  bootMs: 100,
  timings: { bootMs: 100 },
  rows: probeIds.map((pid) => ({
    id: pid,
    name: pid,
    stage: "boot",
    description: pid,
    cells: {
      [id]: { status: "pass", durationMs: 5, attempts: 1 },
    },
  })) as ProbeRow[],
});

const env = {
  generatedAt: "2026-11-29T00:00:00.000Z",
  userAgent: "test-agent",
  crossOriginIsolated: true,
};

describe("mergeRows", () => {
  it("merges cells from all runtimes into one row per probe", () => {
    const merged = mergeRows([run("bolo", ["P1", "P2"]), run("almostnode", ["P1"])]);
    expect(merged).toHaveLength(2);
    const p1 = merged.find((r) => r.id === "P1");
    expect(Object.keys(p1?.cells ?? {}).sort()).toEqual(["almostnode", "bolo"]);
  });

  it("keeps first-runtime probe order stable", () => {
    const merged = mergeRows([run("bolo", ["P2", "P1"]), run("almostnode", ["P1"])]);
    expect(merged.map((r) => r.id)).toEqual(["P2", "P1"]);
  });

  it("does not mutate the input rows", () => {
    const runs = [run("bolo", ["P1"])];
    const snapshot = JSON.stringify(runs);
    mergeRows([...runs, run("almostnode", ["P1"])]);
    expect(JSON.stringify(runs)).toBe(snapshot);
  });
});

describe("buildReport", () => {
  it("marks only measured runtimes as measured", () => {
    const report = buildReport([run("bolo", ["P1"])], env);
    const byKey = Object.fromEntries(report.columns.map((c) => [c.key, c.measured]));
    expect(byKey).toEqual({ bolo: true, webcontainer: false, almostnode: false });
  });

  it("carries injected env through to meta — no hidden clock or navigator", () => {
    const report = buildReport([run("bolo", ["P1"])], env);
    expect(report.meta).toEqual({
      generatedAt: env.generatedAt,
      harness: "@bolojs/parity-harness 0.1.0",
      userAgent: env.userAgent,
      crossOriginIsolated: true,
    });
  });

  it("labels columns for all known runtimes", () => {
    const report = buildReport([], env);
    expect(report.columns.map((c) => c.key)).toEqual(Object.keys(RUNTIME_LABELS));
  });
});
