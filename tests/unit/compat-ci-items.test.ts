import { describe, it, expect } from "vitest";
// @ts-expect-error plain-JS module, no type declarations
import {
  escapeCommand,
  itemOutcome,
  itemSummary,
  jobLinks,
  mergeRecords,
  planItems,
  summaryTable,
} from "../../apps/compat-harness/bin/ci-items.js";
// @ts-expect-error plain-JS module, no type declarations
import { jobLinkFor } from "../../apps/site/compat/scripts/status.js";

const names = {
  packageNames: ["axios", "sha.js", "events"],
  moduleNames: ["events", "fs/promises"],
};

const axios = { kind: "pkg", name: "axios", id: "pkg-000-axios" };
const fsItem = { kind: "node", name: "fs", id: "node-001-fs" };

const pkgRecord = (status: string, extra: Record<string, unknown> = {}) => ({
  id: axios.id,
  report: { validated: true, packages: [{ name: "axios", status, duration: 1200, ...extra }] },
});

const nodeRecord = (statuses: string[], lane?: string) => {
  const results = statuses.map((status, i) => ({
    file: `test/parallel/test-fs-${i}.js`,
    module: "fs",
    status,
    exitCode: status === "pass" ? 0 : 1,
    output: status === "pass" ? "" : "boom | bang",
    ...(lane && status === "fail" ? { expectedFail: { lane } } : {}),
  }));
  const total = results.length;
  const passed = results.filter((r) => r.status === "pass").length;
  const expectedFail = lane === "C" ? total - passed : 0;
  return {
    id: fsItem.id,
    report: {
      validated: true,
      modules: [
        {
          name: "fs",
          passed,
          total,
          expectedFail,
          tests: results.map((r) => ({
            file: r.file,
            status: r.status,
            ...(r.status === "pass" ? {} : { error: r.output }),
          })),
        },
      ],
    },
    raw: [{ module: "fs", results }],
  };
};

describe("compat CI plan", () => {
  it("makes one item per package and per module with artifact-safe ids", () => {
    const { items, subset } = planItems(names);
    expect(subset).toBe(false);
    expect(items.map((i: { id: string }) => i.id)).toEqual([
      "pkg-000-axios",
      "pkg-001-sha-js",
      "pkg-002-events",
      "node-003-events",
      "node-004-fs-promises",
    ]);
  });

  it("marks filtered runs as subsets", () => {
    const { items, subset } = planItems({ ...names, packages: " axios ", modules: "events" });
    expect(subset).toBe(true);
    expect(items.map((i: { name: string }) => i.name)).toEqual(["axios", "events"]);
  });

  it("rejects unknown names and oversized matrices", () => {
    expect(() => planItems({ ...names, packages: "nope" })).toThrow("unknown package: nope");
    const many = Array.from({ length: 257 }, (_, i) => `p${i}`);
    expect(() => planItems({ packageNames: many, moduleNames: [] })).toThrow("256");
  });
});

describe("compat CI outcomes", () => {
  it("maps package status to job colour", () => {
    expect(itemOutcome(axios, pkgRecord("pass")).outcome).toBe("pass");
    expect(itemOutcome(axios, pkgRecord("skip")).outcome).toBe("partial");
    expect(itemOutcome(axios, pkgRecord("fail", { error: "x" })).outcome).toBe("fail");
  });

  it("keeps a partially passing package green and lists its features", () => {
    const record = pkgRecord("partial", {
      features: { passed: 1, total: 2 },
      output: "FEATURE render pass\nFEATURE escaping fail",
    });
    expect(itemOutcome(axios, record)).toEqual({
      outcome: "partial",
      detail: "1/2 features passed",
    });
    const summary = itemSummary(axios, record);
    expect(summary).toContain("| feature render | pass |  |  |");
    expect(summary).toContain("| feature escaping | fail |  |  |");
  });

  it("headlines the error rather than the bundler warnings above it", () => {
    const warning = '[bundle warning] "ts-node" is not installed';
    const error = `${warning}\nUncaught SecurityError: blocked`;
    expect(itemOutcome(axios, pkgRecord("fail", { error })).detail).toBe(
      "Uncaught SecurityError: blocked",
    );
    expect(itemOutcome(axios, pkgRecord("fail", { error: warning })).detail).toBe(warning);
  });

  it("scores Node modules like the compat site", () => {
    expect(itemOutcome(fsItem, nodeRecord(["pass", "pass"])).outcome).toBe("pass");
    expect(itemOutcome(fsItem, nodeRecord(["pass", "fail"])).outcome).toBe("partial");
    expect(itemOutcome(fsItem, nodeRecord(["fail", "fail"])).outcome).toBe("fail");
    expect(itemOutcome(fsItem, nodeRecord(["fail"], "C")).outcome).toBe("partial");
  });

  it("treats leaked canaries, crashes, gaps and wrong content as invalid", () => {
    expect(itemOutcome(axios, undefined).outcome).toBe("invalid");
    expect(itemOutcome(axios, { invalidRun: true }).detail).toContain("INVALID RUN");
    expect(itemOutcome(axios, { error: "harness exited 1" }).outcome).toBe("invalid");
    const other = { report: { validated: true, packages: [{ name: "got", status: "pass" }] } };
    expect(itemOutcome(axios, other).outcome).toBe("invalid");
  });

  it("lists every check in the step summary and escapes table pipes", () => {
    const summary = itemSummary(fsItem, nodeRecord(["pass", "fail"]));
    expect(summary).toContain("### node: fs: partial");
    expect(summary).toContain("| test/parallel/test-fs-0.js | pass |  |");
    expect(summary).toContain("| test/parallel/test-fs-1.js | fail | boom \\| bang |");
    expect(escapeCommand("a%\nb")).toBe("a%25%0Ab");
  });
});

describe("compat CI merge", () => {
  const items = [axios, fsItem];

  it("rebuilds both result files when every item is validated", () => {
    const merged = mergeRecords({
      items,
      records: [nodeRecord(["pass"]), pkgRecord("fail", { error: "x" })],
      nodeVersion: "22.12.0",
      generatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(merged.problems).toEqual([]);
    expect(merged.packageMatrix).toEqual({
      generatedAt: "2026-01-01T00:00:00.000Z",
      validated: true,
      packages: [{ name: "axios", status: "fail", duration: 1200, error: "x" }],
    });
    expect(merged.nodeCompat).toMatchObject({ validated: true, total: 1, pass: 1 });
  });

  it("writes nothing when any item leaked a canary or never reported", () => {
    const leaked = mergeRecords({
      items,
      records: [pkgRecord("pass"), { id: fsItem.id, invalidRun: true }],
      nodeVersion: "22.12.0",
    });
    expect(leaked.problems).toHaveLength(1);
    expect(leaked.nodeCompat).toBeUndefined();
    expect(leaked.packageMatrix).toBeUndefined();
    expect(mergeRecords({ items, records: [], nodeVersion: "22" }).problems).toHaveLength(2);
  });
});

describe("compat CI job links", () => {
  const events = [
    { kind: "pkg", name: "events", id: "a" },
    { kind: "node", name: "events", id: "b" },
    { kind: "node", name: "fs", id: "c" },
  ];
  const links = jobLinks(events, [
    { name: "pkg: events", html_url: "u1" },
    { name: "node: events", html_url: "u2" },
    { name: "Build compat artifact", html_url: "u3" },
  ]);

  it("matches jobs by name and omits unmatched items", () => {
    expect(links).toEqual({ "pkg: events": "u1", "node: events": "u2" });
  });

  it("prefers the package job, matching where a row's status comes from", () => {
    expect(jobLinkFor(links, "events")).toBe("u1");
    expect(jobLinkFor({ "node: fs": "u4" }, "fs")).toBe("u4");
    expect(jobLinkFor(links, "fs")).toBeUndefined();
  });

  it("links every summary row, falling back to the run URL", () => {
    const table = summaryTable({ items: events, records: [], links, runUrl: "run" });
    expect(table).toContain("[pkg: events](u1)");
    expect(table).toContain("[node: fs](run)");
    expect(table).toContain("3 items: 3 invalid, 0 fail, 0 partial, 0 pass");
  });
});
