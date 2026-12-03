// Pure logic behind the one-job-per-item compat workflow (bin/ci.js is the
// I/O shell). Plain ESM with no installed dependencies: the merge job runs it
// on a bare checkout, and tests/unit imports it directly.
import { coreStatus } from "../../site/compat/scripts/status.js";
import { toNodeCompatReport } from "./node-compat-report.js";
import { mergeResults } from "./progress-report.js";

/** GitHub's hard ceiling for the jobs a single matrix may generate. */
export const MATRIX_LIMIT = 256;

const KINDS = { pkg: "package", node: "Node API" };

export const jobName = (item) => `${item.kind}: ${item.name}`;

/** Artifact- and filename-safe id; the index keeps `fs/promises`-style slugs unique. */
const itemId = (kind, name, index) =>
  `${kind}-${String(index).padStart(3, "0")}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

const parseNames = (raw) =>
  String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const select = (kind, all, raw) => {
  const wanted = parseNames(raw);
  if (wanted.length === 0) return all;
  const unknown = wanted.filter((name) => !all.includes(name));
  if (unknown.length > 0) throw new Error(`unknown ${KINDS[kind]}: ${unknown.join(", ")}`);
  return all.filter((name) => wanted.includes(name));
};

/**
 * One matrix entry per npm package and per Node API module. `subset` marks a
 * filtered run, whose results are partial and must never be published.
 */
export const planItems = ({ packageNames, moduleNames, packages, modules }) => {
  const items = [
    ...select("pkg", packageNames, packages).map((name) => ({ kind: "pkg", name })),
    ...select("node", moduleNames, modules).map((name) => ({ kind: "node", name })),
  ].map((item, index) => ({ ...item, id: itemId(item.kind, item.name, index) }));
  if (items.length > MATRIX_LIMIT) {
    throw new Error(`${items.length} items exceed the ${MATRIX_LIMIT}-job matrix limit`);
  }
  return {
    items,
    subset: parseNames(packages).length > 0 || parseNames(modules).length > 0,
  };
};

/** Why a record cannot be used as a measurement, or undefined when it can. */
export const recordProblem = (item, record) => {
  if (!record) return "no result (the job never reported)";
  if (record.invalidRun) return "INVALID RUN: canaries passed";
  if (record.error) return record.error;
  if (item.kind === "pkg") {
    const results = record.report?.packages;
    if (record.report?.validated !== true) return "report is not validated";
    if (results?.length !== 1 || results[0].name !== item.name) {
      return `report does not hold exactly the package ${item.name}`;
    }
    return undefined;
  }
  if (record.report?.validated !== true) return "report is not validated";
  if (record.raw?.length !== 1 || record.raw[0].module !== item.name) {
    return `report does not hold exactly the module ${item.name}`;
  }
  return undefined;
};

/** The line that names the problem: bundler warnings often precede the real error. */
const firstLine = (text) => {
  const lines = String(text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("data:"));
  return lines.find((l) => !l.startsWith("[bundle warning]")) ?? lines[0] ?? "";
};

const cell = (text) => firstLine(text).slice(0, 200).replaceAll("|", "\\|");

/**
 * Collapses a record into what the job shows.
 *
 * - "pass": green.
 * - "partial": green with a warning (some tests failed, only platform-bound
 *   failures remain, or a package was skipped).
 * - "fail": red.
 * - "invalid": red, and nothing from the run may be published.
 */
export const itemOutcome = (item, record) => {
  const problem = recordProblem(item, record);
  if (problem) return { outcome: "invalid", detail: problem };
  if (item.kind === "pkg") {
    const [result] = record.report.packages;
    if (result.status === "pass") return { outcome: "pass", detail: "probe passed" };
    if (result.status === "skip") {
      return {
        outcome: "partial",
        detail: `skipped: ${result.expectation?.reason ?? (firstLine(result.output) || "no reason")}`,
      };
    }
    if (result.status === "partial") {
      const { passed, total } = result.features ?? {};
      const ratio = total ? `${passed}/${total} features passed` : "some features passed";
      return { outcome: "partial", detail: ratio };
    }
    return { outcome: "fail", detail: firstLine(result.error) || "probe failed" };
  }
  const [mod] = record.report.modules;
  const status = coreStatus(mod);
  const platform = mod.expectedFail ? `, ${mod.expectedFail} platform-bound` : "";
  return {
    outcome: status,
    detail: `${mod.passed}/${mod.total} tests passed${platform}`,
  };
};

/** One row per `FEATURE <name> pass|fail` line a probe printed. */
const featureRows = (output) =>
  [...String(output ?? "").matchAll(/^FEATURE[ \t]+(\S+)[ \t]+(pass|fail)[ \t\r]*$/gim)].map(
    ([, name, result]) => `| feature ${cell(name)} | ${result.toLowerCase()} |  |  |`,
  );

const checkRows = (item, record) => {
  if (item.kind === "pkg") {
    const [result] = record.report.packages;
    const seconds = result.duration ? `${(result.duration / 1000).toFixed(1)}s` : "n/a";
    return [
      "| Check | Result | Duration | Detail |",
      "|---|---|---|---|",
      `| install and import probe | ${result.status} | ${seconds} | ${cell(result.error ?? (result.status === "skip" ? result.output : ""))} |`,
      ...featureRows(result.output),
    ];
  }
  const [mod] = record.report.modules;
  return [
    "| Test | Result | Detail |",
    "|---|---|---|",
    ...mod.tests.map((t) => {
      const lane = t.expectedFail ? `[lane ${t.expectedFail.lane}] ` : "";
      const stale = t.unexpectedPass ? "STALE expected-fail, passed anyway" : "";
      return `| ${t.file} | ${t.status} | ${lane}${cell(t.error ?? stale)} |`;
    }),
  ];
};

/** Markdown step summary for one item job. */
export const itemSummary = (item, record) => {
  const { outcome, detail } = itemOutcome(item, record);
  const lines = [`### ${jobName(item)}: ${outcome}`, "", detail.replaceAll("|", "\\|")];
  if (outcome !== "invalid") lines.push("", ...checkRows(item, record));
  return `${lines.join("\n")}\n`;
};

/** Escapes a workflow-command message (`::warning::...`). */
export const escapeCommand = (text) =>
  String(text).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/**
 * Rebuilds the two files the single-job run used to write. `problems` is
 * non-empty when any planned item has no validated measurement; the caller
 * must then publish nothing, which keeps `validated: true` meaning that the
 * canaries failed as expected everywhere.
 */
export const mergeRecords = ({ items, records, nodeVersion, generatedAt }) => {
  const byId = new Map(records.map((r) => [r.id, r]));
  const problems = [];
  const packages = [];
  const modules = [];
  for (const item of items) {
    const record = byId.get(item.id);
    const problem = recordProblem(item, record);
    if (problem) {
      problems.push({ item, problem });
      continue;
    }
    if (item.kind === "pkg") packages.push(...record.report.packages);
    else modules.push(...record.raw);
  }
  if (problems.length > 0) return { problems };
  const stamp = generatedAt ?? new Date().toISOString();
  const order = items.filter((i) => i.kind === "pkg").map((i) => i.name);
  return {
    problems,
    packageMatrix: {
      generatedAt: stamp,
      validated: true,
      packages: mergeResults([], packages, order),
    },
    nodeCompat: toNodeCompatReport(modules, { nodeVersion, generatedAt: stamp }),
  };
};

/** `{ "pkg: axios": <job url> }` from the run's job list; unmatched items are absent. */
export const jobLinks = (items, jobs) => {
  const urls = new Map(jobs.map((j) => [j.name, j.html_url]));
  return Object.fromEntries(
    items.map((i) => [jobName(i), urls.get(jobName(i))]).filter(([, url]) => Boolean(url)),
  );
};

const SEVERITY = ["invalid", "fail", "partial", "pass"];

/** Merge-job summary: counts, then every item (worst first) linked to its job. */
export const summaryTable = ({ items, records, links, runUrl }) => {
  const byId = new Map(records.map((r) => [r.id, r]));
  const rows = items.map((item) => ({ item, ...itemOutcome(item, byId.get(item.id)) }));
  rows.sort((a, b) => SEVERITY.indexOf(a.outcome) - SEVERITY.indexOf(b.outcome));
  const counts = SEVERITY.map((s) => `${rows.filter((r) => r.outcome === s).length} ${s}`);
  return `${[
    "## Compatibility results",
    "",
    `${items.length} items: ${counts.join(", ")}`,
    "",
    "| Item | Outcome | Detail |",
    "|---|---|---|",
    ...rows.map((r) => {
      const url = links[jobName(r.item)] ?? runUrl;
      const label = url ? `[${jobName(r.item)}](${url})` : jobName(r.item);
      return `| ${label} | ${r.outcome} | ${r.detail.slice(0, 200).replaceAll("|", "\\|")} |`;
    }),
  ].join("\n")}\n`;
};
