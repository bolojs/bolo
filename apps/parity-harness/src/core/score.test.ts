import { describe, it, expect } from "vitest";
import {
  countStatuses,
  scoreRuntime,
  scoreStages,
  computeProbeDeltas,
  probesLostToPeers,
  runtimesFromRows,
} from "./score.js";
import type { ProbeRow, RuntimeId } from "../types.js";

const row = (
  id: string,
  cells: Partial<Record<RuntimeId, { status: string }>>,
  stage = "boot",
): ProbeRow =>
  ({
    id,
    name: id,
    stage,
    description: id,
    cells: Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, { ...v, durationMs: 1 }])),
  }) as ProbeRow;

const rows: ProbeRow[] = [
  row("P1", { bolo: { status: "pass" }, webcontainer: { status: "pass" } }, "boot"),
  row("P2", { bolo: { status: "pass" }, webcontainer: { status: "flaky" } }, "fs"),
  row("P3", { bolo: { status: "fail" }, webcontainer: { status: "pass" } }, "fs"),
  row("P4", { bolo: { status: "pass" }, webcontainer: { status: "unsupported" } }, "install"),
  row(
    "P5",
    { bolo: { status: "unsupported" }, webcontainer: { status: "unsupported" } },
    "dev-server",
  ),
  row("P6", { bolo: { status: "error" }, webcontainer: { status: "partial" } }, "network"),
];

describe("countStatuses", () => {
  it("counts each status per runtime", () => {
    expect(countStatuses(rows, "bolo")).toEqual({
      pass: 3,
      fail: 1,
      unsupported: 1,
      error: 1,
    });
  });
  it("ignores runtimes absent from a cell", () => {
    const single = [row("P1", { bolo: { status: "pass" } })];
    expect(countStatuses(single, "webcontainer")).toEqual({});
  });
});

describe("scoreRuntime", () => {
  it("excludes unsupported/skip/error from the evaluated denominator", () => {
    const score = scoreRuntime(rows, "bolo");
    // evaluated = pass(3) + fail(1); unsupported + error not counted.
    expect(score.evaluated).toBe(4);
    expect(score.passRate).toBe(3 / 4);
  });

  it("returns null passRate when nothing was evaluated — never zero", () => {
    const score = scoreRuntime([row("P5", { bolo: { status: "unsupported" } })], "bolo");
    expect(score.evaluated).toBe(0);
    expect(score.passRate).toBeNull();
  });

  it("counts flaky as evaluated but not as a clean pass", () => {
    const score = scoreRuntime(
      [row("P1", { bolo: { status: "pass" } }), row("P2", { bolo: { status: "flaky" } })],
      "bolo",
    );
    expect(score.evaluated).toBe(2);
    expect(score.pass).toBe(1);
    expect(score.flaky).toBe(1);
    expect(score.passRate).toBe(0.5);
    // flaky is not a hard failure either
    expect(score.failing).toBe(0);
  });

  it("counts partial as failing", () => {
    const score = scoreRuntime(
      [row("P6", { webcontainer: { status: "partial" } })],
      "webcontainer",
    );
    expect(score.failing).toBe(1);
    expect(score.fail).toBe(0);
  });
});

describe("scoreStages", () => {
  it("groups scores by the probe's stage", () => {
    const fs = scoreStages(rows, "bolo").find((s) => s.stage === "fs");
    expect(fs).toMatchObject({ stage: "fs", evaluated: 2, pass: 1, failing: 1 });
  });
  it("returns one entry per distinct stage", () => {
    const stages = scoreStages(rows, "bolo").map((s) => s.stage);
    expect(stages).toEqual(["boot", "fs", "install", "dev-server", "network"]);
  });
});

describe("computeProbeDeltas", () => {
  it("partitions runtimes into passed/notPassed per probe", () => {
    const deltas = computeProbeDeltas(rows, ["bolo", "webcontainer"]);
    const p3 = deltas.find((d) => d.id === "P3");
    expect(p3?.passedBy).toEqual(["webcontainer"]);
    expect(p3?.notPassedBy).toEqual(["bolo"]);
  });
  it("treats unsupported as not-passed (capability absent)", () => {
    const deltas = computeProbeDeltas(rows, ["bolo", "webcontainer"]);
    const p4 = deltas.find((d) => d.id === "P4");
    expect(p4?.passedBy).toEqual(["bolo"]);
    expect(p4?.notPassedBy).toEqual(["webcontainer"]);
  });
});

describe("probesLostToPeers", () => {
  it("lists probes this runtime failed that a peer passed", () => {
    const deltas = computeProbeDeltas(rows, ["bolo", "webcontainer"]);
    const lost = probesLostToPeers(deltas, "bolo");
    expect(lost.map((l) => l.delta.id)).toEqual(["P3"]);
    expect(lost[0]?.wonBy).toEqual(["webcontainer"]);
  });
  it("never claims a loss on a probe nobody passed", () => {
    const deltas = computeProbeDeltas(
      [row("P5", { bolo: { status: "unsupported" }, webcontainer: { status: "unsupported" } })],
      ["bolo", "webcontainer"],
    );
    expect(probesLostToPeers(deltas, "bolo")).toEqual([]);
  });
});

describe("runtimesFromRows", () => {
  it("collects runtime keys in first-appearance order", () => {
    expect(runtimesFromRows(rows)).toEqual(["bolo", "webcontainer"]);
  });
});
