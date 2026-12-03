import { boot, type BrowserContainer } from "@bolojs/runtime";
import { NodeTestRunner, type ModuleManifest, type TestResult } from "./runner.js";
import { runCanaries, type CanaryResult } from "./canaries.js";
import { commonIndexSource } from "./test-common.js";
import { PackageMatrixRunner, type PackageResult } from "./package-runner.js";
import { PARTIAL_CHANNEL, PARTIAL_CHANNEL_NAME_GLOBAL } from "./partial-channel.js";

declare global {
  // eslint-disable-next-line no-var
  var __preferLocalBundler: boolean | undefined;
  // eslint-disable-next-line no-var
  var __rolldownBrowserUrl: string | undefined;
}

// Loads @bolojs/registry's rolldown/browser + oxc-transform
// as bare specifiers (served by this app's own Vite dev server from
// node_modules) instead of from esm.sh — see that package's bundle.ts for why
// esm.sh-hosted rolldown panics in real browsers. compat-harness is an
// internal QA tool, never shipped to end users, so bundle size doesn't
// matter here the way it does for apps/site/demo and apps/site/landing.
globalThis.__preferLocalBundler = true;

// Publish the same-origin URL where this dev server serves the
// `@rolldown/browser` package directory, so `bundleEntry`'s rolldown-alias
// plugin (packages/wasm-registry/src/bundle.ts) can rewrite bare `rolldown`
// imports — vite 8.x statically imports the native `rolldown` package, which
// has no browser binding and dies at module init. Serving the browser build
// from this origin (Vite's `/@fs/` prefix, kept un-pre-bundled via
// optimizeDeps.exclude) keeps `import.meta.url` resolvable for its WASI
// worker, which a cross-origin (esm.sh) URL cannot do.
//
// `__rolldownBrowserDist` is injected by vite.config.ts (an absolute path to
// the installed package's `dist/` dir, resolved from wasm-registry's scope).
declare const __rolldownBrowserDist: string;
globalThis.__rolldownBrowserUrl = `${location.origin}/@fs${__rolldownBrowserDist}`;

export interface ExecResult {
  exitCode: number;
  output: string;
  duration?: number;
}

export interface CompatHarness {
  /** True once `boot()` has resolved and `run()`/`exec()` are safe to call. */
  ready: boolean;
  boot(): Promise<void>;
  /** Writes `source` to `path` under the container workdir. Accepts bytes for binary fixtures. */
  write(path: string, source: string | Uint8Array): Promise<void>;
  /** Runs `node <path>` and returns the combined stdout+stderr text, exit code, and elapsed time. */
  exec(path: string): Promise<ExecResult>;
  /**
   * Spawns `node <path>`, waits until it prints its first output (so the program
   * is running), kills it, and reports how long `exit` took to resolve.
   */
  spawnAndKill(path: string): Promise<{ killMs: number; exitCode: number; output: string }>;
  /** Installs npm packages into the container VFS via the container's own package manager. */
  install(names: string[]): Promise<ExecResult>;
  /**
   * Writes `source` to `path` and runs it via `node <path>`, returning the combined
   * stdout+stderr text and exit code. Kept for backwards compatibility.
   */
  run(path: string, source: string): Promise<Omit<ExecResult, "duration">>;
  teardown(): Promise<void>;
}

declare global {
  interface Window {
    __compatHarness: CompatHarness;
    __testResults: { module: string; results: TestResult[] }[] | null;
    __packageResults: PackageResult[] | null;
    /** Liveness + incremental-result channel for the CLI watchdog. */
    __packageProgress: {
      current: string | null;
      startedAt: number;
      last?: string;
      /** Effective per-package deadline — lets the CLI watchdog match the runner. */
      timeoutMs?: number;
    } | null;
    /** Called by the runner after each package; the CLI forwards it to the partial JSONL. */
    [PARTIAL_CHANNEL]?: (result: PackageResult) => void;
    /** Publishes PARTIAL_CHANNEL so the CLI can discover it instead of hardcoding it. */
    [PARTIAL_CHANNEL_NAME_GLOBAL]?: string;
    /** Packages a resumed run should skip (already completed by an earlier run). */
    __packageSkip: string[] | null;
    __runCanaries(): Promise<CanaryResult[]>;
    __runNodeTests(
      filter?: string,
      module?: string,
    ): Promise<{ module: string; results: TestResult[] }[]>;
    __runPackageMatrix(options?: { skip?: string[] }): Promise<PackageResult[]>;
  }
}

let container: BrowserContainer | undefined;

/**
 * Exec ceiling for every probe, slightly above the page-side runner's own
 * 60s deadline so that deadline (not this kill) wins for honest timeouts.
 * Reclaims never-exiting programs: a ref'd interval or a wedged worker keeps
 * its heartbeat alive, so the missed-heartbeat watchdog never fires and
 * nothing else would release `exec()`'s promise.
 */
const EXEC_TIMEOUT_MS = 65_000;

const readAll = async (stream: ReadableStream<string>): Promise<string> => {
  const reader = stream.getReader();
  let output = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    output += value;
  }
  return output;
};

const normalize = (path: string): string => (path.startsWith("/") ? path : `/${path}`);

window.__compatHarness = {
  ready: false,

  boot: async () => {
    if (window.__compatHarness.ready) return;
    container = await boot({ workdirName: "/home/harness" });
    window.__compatHarness.ready = true;
  },

  write: async (path, source) => {
    if (!container) throw new Error("CompatHarness: boot() must resolve before write()");
    const rel = normalize(path);
    const dir = rel.slice(0, rel.lastIndexOf("/"));
    if (dir) await container.fs.mkdir(container.workdir + dir, { recursive: true });
    await container.fs.writeFile(container.workdir + rel, source);
  },

  exec: async (path) => {
    if (!container) throw new Error("CompatHarness: boot() must resolve before exec()");
    const rel = normalize(path);
    const start = performance.now();
    // The ceiling lives on the runtime's Process handle (`SpawnOptions.timeout`
    // → auto-kill), so a program that never exits is reclaimed instead of
    // hanging this promise: the in-page 60s deadline is a setTimeout that
    // cannot fire while the page's main thread is wedged (rolldown
    // Atomics.wait poison), and a process worker that never posts EXIT would
    // otherwise hang forever — the worker's heartbeat keeps the
    // missed-heartbeat watchdog fed, so nothing else reclaims it.
    // Heavy real-toolchain probes (upstream vite builds bundling framework
    // compiler chains) legitimately exceed the matrix-oriented ceiling; the
    // runner may raise it per page-load through a global rather than weakening
    // the matrix default.
    const timeout =
      (globalThis as { __compatHarnessExecTimeout?: number }).__compatHarnessExecTimeout ??
      EXEC_TIMEOUT_MS;
    const proc = container.spawn("node", [rel], { timeout });
    const [output, exitCode] = await Promise.all([readAll(proc.output), proc.exit]);
    const duration = performance.now() - start;
    return { exitCode, output, duration };
  },

  spawnAndKill: async (path) => {
    if (!container) throw new Error("CompatHarness: boot() must resolve before spawnAndKill()");
    const proc = container.spawn("node", [normalize(path)]);
    const reader = proc.output.getReader();
    const first = await reader.read();
    const killedAt = performance.now();
    proc.kill();
    const exitCode = await proc.exit;
    return { killMs: performance.now() - killedAt, exitCode, output: first.value ?? "" };
  },

  install: async (names) => {
    if (!container) throw new Error("CompatHarness: boot() must resolve before install()");
    const start = performance.now();
    const proc = container.spawn("npm", ["install", ...names]);
    const [output, exitCode] = await Promise.all([readAll(proc.output), proc.exit]);
    return { exitCode, output, duration: performance.now() - start };
  },

  run: async (path, source) => {
    await window.__compatHarness.write(path, source);
    const { exitCode, output } = await window.__compatHarness.exec(path);
    return { exitCode, output };
  },

  teardown: async () => {
    const closing = container;
    container = undefined;
    window.__compatHarness.ready = false;
    await closing?.teardown();
  },
};

window.__testResults = null;
window.__packageResults = null;
window.__packageProgress = null;
window.__packageSkip = null;
window[PARTIAL_CHANNEL_NAME_GLOBAL] = PARTIAL_CHANNEL;

window.__runCanaries = async () => {
  await window.__compatHarness.boot();
  await window.__compatHarness.write("/test/common/index.js", commonIndexSource);
  return runCanaries(window.__compatHarness);
};

window.__runNodeTests = async (filter?: string, module?: string) => {
  const response = await fetch("/src/manifest.json");
  const manifest = (await response.json()) as ModuleManifest;
  const runner = new NodeTestRunner(manifest, { testTimeoutMs: 90_000 });
  await runner.boot();
  const results = await runner.runAll(filter ? new RegExp(filter) : undefined, module);
  await runner.teardown();
  window.__testResults = results;
  // A ledger entry that now passes is stale: the fix landed (or the entry was
  // wrong). Alarm loudly so expectations.json gets updated instead of rotting.
  const stale = results.flatMap((m) =>
    m.results
      .filter((r) => r.unexpectedPass)
      .map((r) => `${m.module}/${r.file} [lane ${r.expectedFail?.lane}]`),
  );
  if (stale.length > 0) {
    console.warn(
      `STALE EXPECTED-FAIL: ${stale.length} ledger entries passed — remove them from src/expectations.json:\n  ${stale.join("\n  ")}`,
    );
  }
  console.table(
    results.flatMap((m) =>
      m.results.map((r) => ({
        module: m.module,
        file: r.file.split("/").pop() ?? r.file,
        status: r.unexpectedPass ? `${r.status} (stale expected-fail)` : r.status,
        lane: r.expectedFail?.lane ?? "",
        duration: r.duration ? `${r.duration.toFixed(0)}ms` : "n/a",
      })),
    ),
  );
  return results;
};

window.__runPackageMatrix = async (options?: { skip?: string[] }) => {
  const runner = new PackageMatrixRunner({
    skip: options?.skip ?? window.__packageSkip ?? undefined,
    onPackageStart: (name, timeoutMs) => {
      window.__packageProgress = { current: name, startedAt: Date.now(), timeoutMs };
    },
    onResult: (result) => {
      window.__packageProgress = { current: null, startedAt: Date.now(), last: result.name };
      window[PARTIAL_CHANNEL]?.(result);
    },
  });
  const results = await runner.runAll();
  await runner.teardown();
  window.__packageResults = results;
  window.__packageProgress = null;
  console.table(
    results.map((r) => ({
      name: r.name,
      class: r.class,
      status: r.status,
      duration: r.duration ? `${r.duration.toFixed(0)}ms` : "n/a",
    })),
  );
  return results;
};

const statusEl = document.getElementById("status");
const bootBtn = document.getElementById("bootBtn") as HTMLButtonElement | null;
const runBtn = document.getElementById("runBtn") as HTMLButtonElement | null;
const pkgBtn = document.getElementById("pkgBtn") as HTMLButtonElement | null;
const resultsEl = document.getElementById("results");
const pkgResultsEl = document.getElementById("pkgResults");

const renderResults = (
  results: { module: string; results: TestResult[] }[],
  container: HTMLElement | null,
): void => {
  if (!container) return;
  const rows = results.flatMap((m) =>
    m.results.flatMap((r) => {
      const fileName = r.file.split("/").pop() ?? r.file;
      const header = document.createElement("div");
      header.className = r.status;
      const laneTag = r.expectedFail ? ` [expected-fail lane ${r.expectedFail.lane}]` : "";
      const staleTag = r.unexpectedPass ? " [STALE — remove from expectations.json]" : "";
      header.innerHTML = `<strong>${m.module} / ${fileName}</strong>: ${r.status}${laneTag}${staleTag} ${
        r.duration ? `(${r.duration.toFixed(0)}ms)` : ""
      }`;
      const pre = document.createElement("pre");
      pre.textContent = r.output;
      return [header, pre];
    }),
  );
  container.replaceChildren(...rows);
};

const renderPackageResults = (results: PackageResult[], container: HTMLElement | null): void => {
  if (!container) return;
  const rows = results.map((r) => {
    const div = document.createElement("div");
    div.className = r.status;
    div.innerHTML = `<strong>${r.name}</strong> (${r.class}): ${r.status} ${
      r.duration ? `(${r.duration.toFixed(0)}ms)` : ""
    }`;
    return div;
  });
  container.replaceChildren(...rows);
};

if (statusEl && bootBtn && runBtn && pkgBtn) {
  bootBtn.addEventListener("click", async () => {
    statusEl.textContent = "booting...";
    try {
      await window.__compatHarness.boot();
      statusEl.textContent = "ready";
      runBtn.disabled = false;
      pkgBtn.disabled = false;
    } catch (err) {
      statusEl.textContent = `error: ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  runBtn.addEventListener("click", async () => {
    runBtn.disabled = true;
    statusEl.textContent = "running...";
    resultsEl?.replaceChildren();
    try {
      const results = await window.__runNodeTests();
      statusEl.textContent = "done";
      renderResults(results, resultsEl);
    } catch (err) {
      statusEl.textContent = `error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      runBtn.disabled = false;
    }
  });

  pkgBtn.addEventListener("click", async () => {
    pkgBtn.disabled = true;
    statusEl.textContent = "probing packages...";
    pkgResultsEl?.replaceChildren();
    try {
      const results = await window.__runPackageMatrix();
      statusEl.textContent = "done";
      renderPackageResults(results, pkgResultsEl);
    } catch (err) {
      statusEl.textContent = `error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      pkgBtn.disabled = false;
    }
  });
}
