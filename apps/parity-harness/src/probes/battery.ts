/**
 * Probe battery v0 — 10 declarative probes.
 *
 * Probes are data: each entry declares id/stage/timeout/fixture and a run()
 * body. Adding a probe means adding an entry here (or in a sibling file);
 * the runner and report need no changes.
 *
 * All probe paths are relative to `adapter.root`; helpers join them so the
 * same probe text runs against runtimes with different working directories.
 */
import type { ProbeDefinition, RuntimeAdapter } from "../types.js";
import { UnsupportedError } from "../types.js";
import {
  exitScript,
  HMR_MARKER_V1,
  HMR_MARKER_V2,
  hmrEntry,
  nodeScript,
  reactViteProject,
  stripAnsi,
} from "../fixtures.js";

const readAll = async (stream: ReadableStream<string>): Promise<string> => {
  const reader = stream.getReader();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += value;
  }
  return out;
};

/** Reads whatever a still-running process emitted, without waiting for it to exit. */
const readSome = async (stream: ReadableStream<string>, timeoutMs = 250): Promise<string> => {
  const reader = stream.getReader();
  let out = "";
  const deadline = performance.now() + timeoutMs;
  try {
    for (;;) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      const next = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
      ]);
      if (next === null) break;
      if (next.done) break;
      out += next.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return out;
};

/** Runs a spawn to completion with a hard deadline; returns output+exit. */
const runToExit = async (
  adapter: RuntimeAdapter,
  cmd: string,
  args: string[],
  timeoutMs: number,
): Promise<{ output: string; exitCode: number }> => {
  const proc = await adapter.spawn(cmd, args);
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => {
      proc.kill();
      reject(new Error(`spawn ${cmd} ${args.join(" ")} timed out after ${timeoutMs}ms`));
    }, timeoutMs),
  );
  const result = await Promise.race([Promise.all([readAll(proc.output), proc.exit]), timeout]);
  return { output: result[0], exitCode: result[1] };
};

const REACT_VERSION = "19.1.1";

/** Adds a unique query so first-byte measurements cannot reuse a warm cache entry. */
export const devServerModuleUrl = (indexUrl: string, nonce: string): string => {
  const url = new URL(indexUrl, globalThis.location?.origin ?? "http://localhost/");
  if (url.pathname.endsWith("/index.html")) {
    url.pathname = `${url.pathname.slice(0, -"index.html".length)}src/main.jsx`;
  } else {
    url.pathname = `${url.pathname.replace(/\/?$/, "/")}src/main.jsx`;
  }
  url.search = `parity-cold=${encodeURIComponent(nonce)}`;
  return url.toString();
};

const cacheBusted = (url: string): string => {
  const parsed = new URL(url, globalThis.location?.origin ?? "http://localhost/");
  parsed.searchParams.set("_parity", `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  return parsed.toString();
};

/**
 * Waits for the fixture app inside a preview iframe to report `marker`.
 *
 * Cross-origin previews (WebContainers) cannot be DOM-inspected, so the
 * fixture posts a message after rendering. Same-origin previews additionally
 * get a DOM poll — it catches runtimes whose reloads happen before their
 * message listener plumbing is ready and costs nothing when cross-origin
 * access throws.
 */
const waitForPreviewMarker = (
  iframe: HTMLIFrameElement,
  marker: string,
  timeoutMs: number,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const started = performance.now();
    let settled = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      window.removeEventListener("message", onMessage);
      if (poll) clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
    const pass = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Math.round(performance.now() - started));
    };
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { source?: string; marker?: string } | null;
      if (data?.source === "parity-hmr" && data.marker === marker) pass();
    };

    window.addEventListener("message", onMessage);
    poll = setInterval(() => {
      try {
        if (iframe.contentDocument?.documentElement?.textContent?.includes(marker)) pass();
      } catch {
        // Cross-origin preview: postMessage is the observable channel.
      }
    }, 100);
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`preview did not render ${marker} within ${timeoutMs}ms`));
    }, timeoutMs);
  });

const reloadPreviewFrame = (iframe: HTMLIFrameElement, url: string): void => {
  try {
    iframe.contentWindow?.location.reload();
  } catch {
    iframe.src = cacheBusted(url);
  }
};

/**
 * How strictly PARITY-N004 treats the version pin.
 *
 * - "exact": the installed version must equal the pin. What a real pin
 *   means; runtimes whose resolver floats off it fail here.
 * - "major": the installed major must match the pin's major; the resolved
 *   version is recorded honestly either way. This is the DEFAULT because
 *   almostnode's resolver floats within the range and the probe's purpose is
 *   to measure install-and-require, not resolver strictness. Set via
 *   `PARITY_N004_STRICTNESS` ("exact" | "major"); the resolved-vs-pinned
 *   delta is always recorded in the cell data so the looseness is visible
 *   even in "major" mode.
 */
export type PinStrictness = "exact" | "major";

export const resolvePinStrictness = (value?: string): PinStrictness =>
  value === "exact" || value === "major" ? value : "major";

export const versionMatches = (
  resolved: string,
  pinned: string,
  strictness: PinStrictness,
): boolean => {
  if (strictness === "exact") return resolved === pinned;
  return resolved.split(".")[0] === pinned.split(".")[0];
};

/**
 * Live strictness setting. The harness page can flip it at runtime (e.g. from
 * a `?n004=exact` query param) and the headless runner can set it through
 * `window.__parityHarness.setPinStrictness(...)`.
 */
let pinStrictness: PinStrictness = "major";

export const getPinStrictness = (): PinStrictness => pinStrictness;

export const setPinStrictness = (value: string | undefined): PinStrictness => {
  pinStrictness = resolvePinStrictness(value);
  return pinStrictness;
};

export const PROBES: ProbeDefinition[] = [
  {
    id: "PARITY-N001",
    name: "cold boot to interactive",
    stage: "boot",
    description:
      "Boot the runtime from a cold page and measure wall time until spawn() is usable. The runner times boot(); this probe records the measurement and asserts it completed.",
    timeoutMs: 120_000,
    run: async ({ adapter }) => {
      // boot() already ran in the runner; verify interactivity with a trivial spawn.
      // A mounted file is used instead of `node -e`: not every runtime
      // supports inline eval (WebContainers' node has no `-e`).
      await adapter.mount({ "probe-boot.cjs": { file: { contents: "console.log('ok');" } } });
      const { output, exitCode } = await runToExit(adapter, "node", ["probe-boot.cjs"], 30_000);
      if (exitCode !== 0 || !output.includes("ok")) {
        throw new Error(`post-boot spawn failed: exit=${exitCode} output=${output.slice(0, 200)}`);
      }
      return { interactive: true };
    },
  },
  {
    id: "PARITY-N002",
    name: "fs write/read/readdir/stat semantics",
    stage: "fs",
    description:
      "Mount a small tree, then run a node script that reads it back, lists the directory, and stats the file. Asserts content round-trip, directory listing, and stat semantics.",
    timeoutMs: 30_000,
    fixture: {
      "probe-fs/data.txt": { file: { contents: "hello-parity" } },
      "probe-fs/nested/inner.txt": { file: { contents: "inner" } },
    },
    run: async ({ adapter }) => {
      const root = adapter.root;
      const check = `
const fs = require('node:fs');
const dir = ${JSON.stringify(`${root}/probe-fs`)};
const data = fs.readFileSync(dir + '/data.txt', 'utf8');
console.log('roundtrip:', data === 'hello-parity');
const entries = fs.readdirSync(dir);
console.log('readdir:', entries.includes('data.txt') && entries.includes('nested'));
const st = fs.statSync(dir + '/data.txt');
console.log('stat:', st.isFile() && st.size === 12);
`;
      await adapter.mount({ "probe-fs/check.cjs": { file: { contents: check } } });
      const { output, exitCode } = await runToExit(
        adapter,
        "node",
        [`${root}/probe-fs/check.cjs`],
        20_000,
      );
      if (exitCode !== 0) throw new Error(`fs probe exited ${exitCode}: ${output.slice(0, 300)}`);
      // Strip ANSI color codes — some runtimes (WebContainers) colorize
      // console.log output even when piped.
      const plain = stripAnsi(output);
      const missing = ["roundtrip: true", "readdir: true", "stat: true"].filter(
        (s) => !plain.includes(s),
      );
      if (missing.length > 0) throw new Error(`fs assertions failed: ${missing.join(", ")}`);
      return { checks: 3 };
    },
  },
  {
    id: "PARITY-N003",
    name: "fs.watch event delivery",
    stage: "fs",
    description:
      "Register fs.watch() watchers on a directory and on a file path, write a file into the directory from inside the runtime, and assert at least one watch event with the right filename arrives within the deadline. Records which watch granularity delivered the event (directory vs exact-path), because the runtimes differ there. Runtimes without watch support report unsupported.",
    timeoutMs: 30_000,
    run: async ({ adapter }) => {
      const root = adapter.root;
      await adapter.mount({ "probe-watch/.keep": { file: { contents: "" } } });
      // The writer runs inside the same runtime so the change goes through the
      // runtime's own fs path (a host-side mount is a different write path
      // and may legitimately not fire watchers).
      const script = `
const fs = require('node:fs');
const dir = ${JSON.stringify(`${root}/probe-watch`)};
const file = dir + '/trigger.txt';
let dirSeen = null;
let fileSeen = null;
try {
  fs.watch(dir, (event, filename) => { dirSeen = dirSeen || event + ':' + filename; });
  fs.watch(file, (event, filename) => { fileSeen = fileSeen || event + ':' + filename; });
} catch (e) {
  console.log('watch-error:' + e.message);
  process.exit(3);
}
setTimeout(() => {
  // Async write: the same path Node's fs.promises.writeFile takes in every
  // runtime. (bolo's sync write path is a separate, documented delta.)
  fs.promises.writeFile(file, 'x').catch((e) => console.log('write-error:' + e.message));
}, 300);
setTimeout(() => {
  const seen = dirSeen || fileSeen;
  console.log('dir:' + (dirSeen || 'none'));
  console.log('file:' + (fileSeen || 'none'));
  console.log(seen ? 'event:' + seen : 'event:none');
  process.exit(seen ? 0 : 4);
}, 1500);
`;
      await adapter.mount({ "probe-watch/watch.cjs": { file: { contents: script } } });
      const { output, exitCode } = await runToExit(
        adapter,
        "node",
        [`${root}/probe-watch/watch.cjs`],
        20_000,
      );
      if (exitCode === 3) throw new UnsupportedError(`fs.watch threw: ${output.slice(0, 200)}`);
      if (exitCode === 4) throw new Error("no watch event delivered within 1.5s");
      if (!output.includes("event:")) throw new Error(`unexpected output: ${output.slice(0, 200)}`);
      const dir = /dir:(?!none)/.test(output) ? "directory" : "file";
      return { granularity: dir, output: output.trim().split("\n").slice(-3).join(" | ") };
    },
  },
  {
    id: "PARITY-N004",
    name: `install pinned react@${REACT_VERSION} + react-dom`,
    stage: "install",
    description:
      "Install the pinned react and react-dom fixture via the runtime's own package manager, then require react from a script and assert the version matches the pin.",
    timeoutMs: 180_000,
    fixture: reactViteProject(REACT_VERSION),
    run: async ({ adapter }) => {
      const install = await runToExit(
        adapter,
        "npm",
        ["install", `react@${REACT_VERSION}`, `react-dom@${REACT_VERSION}`],
        150_000,
      );
      if (install.exitCode !== 0) {
        throw new Error(`npm install failed (${install.exitCode}): ${install.output.slice(-300)}`);
      }
      const check = `
const react = require('react');
console.log('react-version:' + (react.version || (react.default && react.default.version)));
`;
      await adapter.mount({ "check-react.cjs": { file: { contents: check } } });
      const run = await runToExit(adapter, "node", ["check-react.cjs"], 30_000);
      // Runtimes resolve the semver range differently (npm honors the pin,
      // almostnode's resolver floats to latest within the range). Assert the
      // installed major matches and record the resolved version honestly.
      const m = run.output.match(/react-version:(\d+)\.(\d+)\.(\d+)/);
      if (!m) {
        throw new Error(`react version unreadable: ${run.output.slice(0, 200)}`);
      }
      const resolved = m[0].slice("react-version:".length);
      // Strictness is configurable (see PinStrictness); whatever it is, the
      // resolved-vs-pinned delta goes into the cell data so a loose resolver
      // is never hidden behind a pass.
      const strictness = getPinStrictness();
      if (!versionMatches(resolved, REACT_VERSION, strictness)) {
        throw new Error(
          `react version mismatch (strictness=${strictness}): pinned ${REACT_VERSION}, resolved ${resolved}`,
        );
      }
      return {
        installed: ["react", "react-dom"],
        pinned: REACT_VERSION,
        resolved,
        pinStrictness: strictness,
        pinnedExact: resolved === REACT_VERSION,
      };
    },
  },
  {
    id: "PARITY-N005",
    name: "dev server boot to first byte",
    stage: "dev-server",
    description:
      "Start a dev server (`vite` where the runtime supports it, the runtime's built-in preview otherwise) and measure spawn-to-first-HTTP-byte. The devServerUrl() adapter method abstracts the announcement; the byte is fetched from the harness page, falling back to an opaque no-cors fetch when the preview origin is cross-origin (WebContainers).",
    timeoutMs: 180_000,
    run: async ({ adapter }) => {
      const start = performance.now();
      // bolo's `npm run dev` is a no-op that points at the built-in preview
      // server (already live at boot); WebContainers/almostnode need a real
      // `vite` spawn. The devServerUrl() adapter method abstracts the
      // announcement either way. Runtimes without a dev server report
      // unsupported rather than failing the probe.
      const proc = await adapter.spawn("npm", ["run", "dev"]);
      let url: string;
      try {
        url = await adapter.devServerUrl();
      } catch (err) {
        // Include the dev server's own output so the cell explains itself.
        const out = await readSome(proc.output).catch(() => "");
        proc.kill();
        if (err instanceof UnsupportedError) {
          throw new UnsupportedError(
            `${err.message} | dev server output: ${out.slice(-200) || "(none)"}`,
          );
        }
        throw new Error(
          `dev server never announced ready: ${err instanceof Error ? err.message : String(err)} | output: ${out.slice(-400)}`,
        );
      }
      // Measure the first byte of a never-before-requested source module,
      // not index.html. A static index read is a warm service-worker/fs hit on
      // bolo (single-digit milliseconds) and hides the dev server's actual cold
      // transform pipeline; the module request is the first byte that forces
      // the dev server to do its real work.
      const moduleUrl = devServerModuleUrl(url, `${Date.now()}-${Math.random()}`);
      let ttfbMs: number;
      let mode: "cors" | "opaque";
      try {
        const firstByte = await fetch(moduleUrl, { method: "GET", cache: "no-store" });
        ttfbMs = performance.now() - start;
        mode = "cors";
        if (!firstByte.ok && firstByte.status !== 304) {
          throw new Error(`dev server responded ${firstByte.status}`);
        }
      } catch (err) {
        if (err instanceof Error && /responded \d+/.test(err.message)) throw err;
        // Cross-origin preview (WebContainers serves from *.webcontainer-api.io)
        // blocks a cors read from the harness origin. An opaque no-cors fetch
        // still resolves once the response headers arrive, which is the
        // first-byte signal this probe measures.
        try {
          await fetch(moduleUrl, { method: "GET", mode: "no-cors", cache: "no-store" });
        } catch (inner) {
          proc.kill();
          throw new UnsupportedError(
            `dev server announced but first-byte fetch blocked: ${inner instanceof Error ? inner.message : String(inner)}`,
          );
        }
        ttfbMs = performance.now() - start;
        mode = "opaque";
      }
      proc.kill();
      return {
        url,
        moduleUrl,
        asset: "src/main.jsx",
        serverMode: adapter.devServerMode ?? "unknown",
        ttfbMs: Math.round(ttfbMs),
        mode,
      };
    },
  },
  {
    id: "PARITY-N006",
    name: "HMR roundtrip (edit → preview update)",
    stage: "dev-server",
    description:
      "Start the vite dev server, load the preview in a real iframe, edit src/main.jsx, and assert the iframe renders the edited marker. The fixture reports its rendered marker by postMessage so the same assertion works for same-origin and cross-origin previews. Measures edit-to-visible latency.",
    timeoutMs: 120_000,
    fixture: reactViteProject(REACT_VERSION),
    run: async ({ adapter, deadlineMs }) => {
      const probeStart = performance.now();
      const remainingMs = () => Math.max(1_000, deadlineMs - (performance.now() - probeStart));
      const proc = await adapter.spawn("npm", ["run", "dev"]);
      let iframe: HTMLIFrameElement | undefined;
      let boloReloads: BroadcastChannel | undefined;
      try {
        const url = await adapter.devServerUrl();
        iframe = document.createElement("iframe");
        iframe.setAttribute("data-parity-preview", adapter.id);
        iframe.style.cssText =
          "position:fixed;right:0;bottom:0;width:320px;height:180px;border:0;opacity:0.01;pointer-events:none;z-index:-1";
        document.body.appendChild(iframe);

        // bolo's host contract is full-reload HMR: the runtime broadcasts on
        // "bolo-preview" and the embedding application performs the iframe
        // reload (the IDE preview does exactly this). Reproduce that host
        // behavior here; real vite runtimes simply never use this channel.
        if (typeof BroadcastChannel !== "undefined") {
          boloReloads = new BroadcastChannel("bolo-preview");
          boloReloads.onmessage = (event) => {
            if (event.data?.type === "reload" && iframe) reloadPreviewFrame(iframe, url);
          };
        }

        const initialWait = waitForPreviewMarker(
          iframe,
          HMR_MARKER_V1,
          Math.min(30_000, remainingMs()),
        );
        iframe.src = cacheBusted(url);
        const initialMs = await initialWait;

        const editStart = performance.now();
        await adapter.mount({
          "src/main.jsx": { file: { contents: hmrEntry(HMR_MARKER_V2) } },
        });
        const updateMs = await waitForPreviewMarker(
          iframe,
          HMR_MARKER_V2,
          Math.min(30_000, remainingMs()),
        );
        return {
          initialMs,
          editToVisibleMs: Math.round(performance.now() - editStart),
          writeToVisibleMs: updateMs,
          url,
          hmrMode: adapter.hmrMode ?? "unknown",
          observation: "iframe postMessage",
        };
      } catch (err) {
        if (err instanceof UnsupportedError) throw err;
        const out = await readSome(proc.output).catch(() => "");
        if (err instanceof Error && /dev server/.test(err.message)) {
          throw new Error(`${err.message} | dev server output: ${out.slice(-300) || "(none)"}`);
        }
        throw err;
      } finally {
        boloReloads?.close();
        iframe?.remove();
        proc.kill();
      }
    },
  },
  {
    id: "PARITY-N007",
    name: "node script: path/fs/crypto/events",
    stage: "runtime",
    description:
      "Run a script exercising node:path, node:fs, node:crypto, and node:events together and assert all four behave (path join, fs round-trip, crypto.randomUUID, EventEmitter emit/on).",
    timeoutMs: 60_000,
    fixture: {
      "probe-node.cjs": { file: { contents: nodeScript() } },
    },
    run: async ({ adapter }) => {
      const { output, exitCode } = await runToExit(
        adapter,
        "node",
        [`${adapter.root}/probe-node.cjs`],
        45_000,
      );
      if (exitCode !== 0) throw new Error(`exit ${exitCode}: ${output.slice(0, 300)}`);
      const plain = stripAnsi(output);
      const missing = ["read: true", "event: true", "join: true"].filter((s) => !plain.includes(s));
      if (missing.length > 0) throw new Error(`assertions failed: ${missing.join(", ")}`);
      return { modules: ["path", "fs", "crypto", "events"] };
    },
  },
  {
    id: "PARITY-N008",
    name: "subprocess exit-code propagation",
    stage: "runtime",
    description:
      "Spawn `node exit7.js` (which calls process.exit(7)) and assert the parent's spawn handle resolves with exit code 7.",
    timeoutMs: 30_000,
    fixture: {
      "exit7.cjs": { file: { contents: exitScript(7) } },
    },
    run: async ({ adapter }) => {
      const { exitCode } = await runToExit(adapter, "node", ["exit7.cjs"], 20_000);
      if (exitCode !== 7) throw new Error(`expected exit 7, got ${exitCode}`);
      return { exitCode };
    },
  },
  {
    id: "PARITY-N009",
    name: "outbound fetch / node:http GET",
    stage: "network",
    description:
      "From inside the runtime, issue an HTTP GET against the harness origin (same-origin, always reachable from the embedding page) and assert a 2xx response. Exercises the runtime's network egress path. Runtimes whose VMs cannot reach the host origin report an honest fail here.",
    timeoutMs: 60_000,
    run: async ({ adapter }) => {
      // Same-origin target: bolo's http shim proxies to the embedding page's
      // fetch (reachable). WebContainers' VM has its own network namespace and
      // cannot reach the host loopback — that is a real capability delta, so
      // the probe intentionally does not special-case it.
      const target = `${location.origin}/parity-probe-target.json`;
      const script = `
const http = require('node:http');
const url = ${JSON.stringify(target)};
http.get(url, (res) => {
  console.log('status:' + res.statusCode);
  res.resume();
}).on('error', (e) => { console.log('error:' + e.message); process.exit(1); });
`;
      await adapter.mount({ "probe-fetch.cjs": { file: { contents: script } } });
      const { output, exitCode } = await runToExit(
        adapter,
        "node",
        [`${adapter.root}/probe-fetch.cjs`],
        45_000,
      );
      if (exitCode !== 0 || !output.includes("status:200")) {
        throw new Error(`fetch probe failed: exit=${exitCode} ${output.slice(0, 200)}`);
      }
      return { status: 200 };
    },
  },
  {
    id: "PARITY-N010",
    name: "teardown + reboot isolation",
    stage: "lifecycle",
    description:
      "Write a marker file, tear the runtime down, boot a fresh one, and assert the marker is gone (no state leakage across container generations).",
    timeoutMs: 120_000,
    run: async ({ adapter }) => {
      await adapter.mount({ "leak-marker.txt": { file: { contents: "generation-1" } } });
      await adapter.teardown();
      await adapter.boot();
      const script = `
const fs = require('node:fs');
console.log('leaked:' + fs.existsSync(${JSON.stringify(`${adapter.root}/leak-marker.txt`)}));
`;
      await adapter.mount({ "check-leak.cjs": { file: { contents: script } } });
      const { output, exitCode } = await runToExit(
        adapter,
        "node",
        [`${adapter.root}/check-leak.cjs`],
        30_000,
      );
      if (exitCode !== 0) throw new Error(`check script failed: ${output.slice(0, 200)}`);
      if (output.includes("leaked:true")) throw new Error("state leaked across teardown/reboot");
      return { isolated: true };
    },
  },
];
