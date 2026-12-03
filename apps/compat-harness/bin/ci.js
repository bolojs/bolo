#!/usr/bin/env node
// CI entry points for the one-job-per-item compat workflow. Logic lives in
// ci-items.js; this file only does I/O. No installed dependencies: `plan` and
// `merge` run on a bare checkout.
//
//   plan    write `items` and `subset` outputs (env PACKAGES, NODE_APIS)
//   run     measure one item and write its record (env ITEM, RECORD)
//   report  step summary + annotation for that record; exit 1 on red
//   merge   rebuild the result files from every record
import { spawn } from "node:child_process";
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  escapeCommand,
  itemOutcome,
  itemSummary,
  jobLinks,
  jobName,
  mergeRecords,
  planItems,
  summaryTable,
} from "./ci-items.js";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src");
const resultsDir = join(here, "..", "..", "site", "landing", "public", "results");

/** Ceiling for one CLI attempt; the slowest module (timers) takes about 2 minutes. */
const ATTEMPT_TIMEOUT_MS = 10 * 60_000;
const ATTEMPTS = 2;

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path, data) => writeFile(path, `${JSON.stringify(data, null, 2)}\n`);

const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`missing env ${name}`);
  return value;
};

const appendTo = async (envName, text) => {
  const path = process.env[envName];
  if (path) await appendFile(path, text);
  else process.stdout.write(text);
};

const plan = async () => {
  const matrix = await readJson(join(srcDir, "package-matrix.json"));
  const manifest = await readJson(join(srcDir, "manifest.json"));
  const { items, subset } = planItems({
    packageNames: matrix.packages.map((p) => p.name),
    moduleNames: Object.keys(manifest.modules),
    packages: process.env.PACKAGES,
    modules: process.env.NODE_APIS,
  });
  console.log(`${items.length} items (subset: ${subset})`);
  await appendTo("GITHUB_OUTPUT", `items=${JSON.stringify(items)}\nsubset=${subset}\n`);
};

const runCli = (args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [join(here, "cli.js"), ...args], {
      stdio: ["ignore", "inherit", "pipe"],
      timeout: ATTEMPT_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
      stderr = (stderr + chunk).slice(-20_000);
    });
    child.on("close", (code, signal) => resolve({ code, signal, stderr }));
  });

const run = async () => {
  const item = JSON.parse(env("ITEM"));
  const recordPath = env("RECORD");
  const url = process.env.HARNESS_URL || "http://localhost:5173";
  const output = join(tmpdir(), `${item.id}.report.json`);
  const rawOutput = join(tmpdir(), `${item.id}.raw.json`);
  const filter =
    item.kind === "pkg"
      ? ["--packages", JSON.stringify([item.name])]
      : ["--mode", "node-tests", "--module", item.name, "--raw-output", rawOutput];

  let record;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    await Promise.all([rm(output, { force: true }), rm(rawOutput, { force: true })]);
    const { code, signal, stderr } = await runCli([...filter, "--url", url, "--output", output]);
    record = { id: item.id, kind: item.kind, name: item.name, attempt };
    // A leaked canary is a broken scorer, not a flake: never retried.
    if (/^Error: INVALID RUN:/m.test(stderr)) {
      record.invalidRun = true;
      break;
    }
    if (code === 0) {
      record.report = await readJson(output);
      if (item.kind === "node") record.raw = await readJson(rawOutput);
      break;
    }
    record.error = `harness exited ${code ?? signal} after ${attempt} attempt(s)`;
    console.error(record.error);
  }
  await mkdir(dirname(recordPath), { recursive: true });
  await writeJson(recordPath, record);
};

const report = async () => {
  const item = JSON.parse(env("ITEM"));
  const record = await readJson(env("RECORD")).catch(() => undefined);
  const { outcome, detail } = itemOutcome(item, record);
  await appendTo("GITHUB_STEP_SUMMARY", itemSummary(item, record));
  const message = escapeCommand(`${jobName(item)} ${outcome}: ${detail}`);
  if (outcome === "pass") return;
  if (outcome === "partial") {
    console.log(`::warning title=${jobName(item)}::${message}`);
    return;
  }
  console.log(`::error title=${jobName(item)}::${message}`);
  process.exitCode = 1;
};

const readRecords = async (dir) => {
  const names = await readdir(dir).catch(() => []);
  return Promise.all(names.filter((n) => n.endsWith(".json")).map((n) => readJson(join(dir, n))));
};

/** NDJSON of `{name, html_url}` lines; a failed API call just means no job links. */
const readJobs = async (path) => {
  if (!path) return [];
  const text = await readFile(path, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
};

const merge = async () => {
  const items = JSON.parse(env("ITEMS"));
  const records = await readRecords(env("RECORDS_DIR"));
  const manifest = await readJson(join(srcDir, "manifest.json"));
  const links = jobLinks(items, await readJobs(process.env.JOBS_FILE));
  console.log(`resolved ${Object.keys(links).length}/${items.length} job links`);
  if (process.env.JOB_LINKS_FILE) await writeJson(process.env.JOB_LINKS_FILE, links);
  await appendTo(
    "GITHUB_STEP_SUMMARY",
    summaryTable({ items, records, links, runUrl: process.env.RUN_URL }),
  );

  const merged = mergeRecords({ items, records, nodeVersion: manifest.nodeVersion });
  if (merged.problems.length > 0) {
    for (const { item, problem } of merged.problems) {
      console.log(`::error title=${jobName(item)}::${escapeCommand(problem)}`);
    }
    console.error(
      `INCOMPLETE RUN: ${merged.problems.length} item(s) have no validated result; nothing written.`,
    );
    process.exitCode = 1;
    return;
  }
  await writeJson(join(resultsDir, "package-matrix.json"), merged.packageMatrix);
  await writeJson(join(resultsDir, "node-compat.json"), merged.nodeCompat);
  if (merged.nodeCompat.staleExpected > 0) {
    console.log(
      `::warning::${merged.nodeCompat.staleExpected} expected-fail ledger entries now pass (stale expectations)`,
    );
  }
};

const commands = { plan, run, report, merge };
const command = commands[process.argv[2]];
if (!command) {
  console.error(`usage: ci.js ${Object.keys(commands).join(" | ")}`);
  process.exit(2);
}
await command();
