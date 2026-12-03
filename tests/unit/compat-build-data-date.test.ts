import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const compatDir = join(repoRoot, "apps", "site", "compat");
const resultsDir = join(repoRoot, "apps", "site", "landing", "public", "results");
const harnessSrcDir = join(repoRoot, "apps", "compat-harness", "src");

// build-data.js resolves its inputs/outputs relative to its own location, so
// the test mirrors that layout under a temp dir and runs the real script
// there. Nothing in the repo's src/data is touched.
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "build-data-"));
  const scriptDir = join(root, "apps", "site", "compat", "scripts");
  mkdirSync(scriptDir, { recursive: true });
  copyFileSync(join(compatDir, "scripts", "build-data.js"), join(scriptDir, "build-data.js"));
  copyFileSync(join(compatDir, "scripts", "status.js"), join(scriptDir, "status.js"));

  const sandboxResults = join(root, "apps", "site", "landing", "public", "results");
  mkdirSync(sandboxResults, { recursive: true });
  for (const f of ["node-compat.json", "package-matrix.json", "tools.json"]) {
    copyFileSync(join(resultsDir, f), join(sandboxResults, f));
  }

  const sandboxHarness = join(root, "apps", "compat-harness", "src");
  mkdirSync(sandboxHarness, { recursive: true });
  for (const f of ["expectations.json", "package-expectations.json"]) {
    copyFileSync(join(harnessSrcDir, f), join(sandboxHarness, f));
  }
  return { root, script: join(scriptDir, "build-data.js") };
}

// Shifts the wall clock 30 days into the future for the child process. If
// build-data.js still stamped "today" from the clock, every date below would
// land ~30 days after the CI run that produced the results.
const FAKE_CLOCK = `
const RealDate = Date;
const OFFSET = 30 * 24 * 60 * 60 * 1000;
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [RealDate.now() + OFFSET]));
  }
  static now() {
    return RealDate.now() + OFFSET;
  }
};
`;

function expectedRunInstant() {
  const stamps = ["node-compat.json", "package-matrix.json"]
    .map((f) => JSON.parse(readFileSync(join(resultsDir, f), "utf8")).generatedAt)
    .filter((v) => typeof v === "string" && !Number.isNaN(Date.parse(v)))
    .map((v) => new Date(v).toISOString())
    .sort();
  return stamps.at(-1);
}

describe("build-data run dates", () => {
  it("stamps the CI results date, not the build clock", () => {
    const { root, script } = sandbox();
    try {
      const clockPath = join(root, "fake-clock.mjs");
      writeFileSync(clockPath, FAKE_CLOCK);
      execFileSync(
        process.execPath,
        ["--import", pathToFileURL(clockPath).href, script],
        { cwd: root, stdio: "pipe" },
      );

      const dataDir = join(root, "apps", "site", "compat", "src", "data");
      const runInstant = expectedRunInstant();
      const runDate = runInstant?.slice(0, 10);
      expect(runDate).toBeTruthy();

      const latest = JSON.parse(readFileSync(join(dataDir, "latest.json"), "utf8"));
      const dates = Object.values(latest).map((e) => (e as { date: string }).date);
      expect(dates.length).toBeGreaterThan(0);
      for (const d of dates) expect(d).toBe(runDate);

      const history = JSON.parse(readFileSync(join(dataDir, "history.json"), "utf8"));
      const historyDates = Object.values(history).flatMap((entries) =>
        (entries as Array<{ date: string }>).map((e) => e.date),
      );
      for (const d of historyDates) expect(d <= runDate!).toBe(true);
      expect(historyDates).toContain(runDate);

      const packages = JSON.parse(readFileSync(join(dataDir, "packages.json"), "utf8"));
      expect(packages.meta.generatedAt).toBe(runInstant);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
