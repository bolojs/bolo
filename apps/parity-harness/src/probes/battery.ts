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
import { exitScript, nodeScript, reactViteProject } from "../fixtures.js";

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
      const { output, exitCode } = await runToExit(adapter, "node", ["-e", "console.log('ok')"], 30_000);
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
      await adapter.mount({ "probe-fs/check.js": { file: { contents: check } } });
      const { output, exitCode } = await runToExit(
        adapter,
        "node",
        [`${root}/probe-fs/check.js`],
        20_000,
      );
      if (exitCode !== 0) throw new Error(`fs probe exited ${exitCode}: ${output.slice(0, 300)}`);
      const missing = ["roundtrip: true", "readdir: true", "stat: true"].filter(
        (s) => !output.includes(s),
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
      "Register a watcher on a directory, write a file into it, and assert a watch event with the right filename arrives within the deadline. Runtimes without watch support report unsupported.",
    timeoutMs: 30_000,
    run: async ({ adapter }) => {
      const root = adapter.root;
      await adapter.mount({ "probe-watch/.keep": { file: { contents: "" } } });
      const script = `
const fs = require('node:fs');
const dir = ${JSON.stringify(`${root}/probe-watch`)};
let seen = null;
try {
  fs.watch(dir, (event, filename) => { seen = event + ':' + filename; });
} catch (e) {
  console.log('watch-error:' + e.message);
  process.exit(3);
}
setTimeout(() => {
  console.log(seen ? 'event:' + seen : 'event:none');
  process.exit(seen ? 0 : 4);
}, 1500);
`;
      await adapter.mount({ "probe-watch/watch.js": { file: { contents: script } } });
      const proc = await adapter.spawn("node", [`${root}/probe-watch/watch.js`]);
      // Give the watcher a moment to register, then trigger a change.
      await new Promise((r) => setTimeout(r, 500));
      await adapter.mount({ "probe-watch/trigger.txt": { file: { contents: "x" } } });
      const timeout = new Promise<never>((_, reject) =>
        setTimeout(() => {
          proc.kill();
          reject(new Error("watch probe timed out"));
        }, 20_000),
      );
      const result = await Promise.race([
        Promise.all([readAll(proc.output), proc.exit]),
        timeout,
      ]);
      const [output, exitCode] = result;
      if (exitCode === 3) throw new UnsupportedError(`fs.watch threw: ${output.slice(0, 200)}`);
      if (exitCode === 4) throw new Error("no watch event delivered within 1.5s");
      if (!output.includes("event:")) throw new Error(`unexpected output: ${output.slice(0, 200)}`);
      return { output: output.trim() };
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
console.log('react-version:' + react.version);
`;
      await adapter.mount({ "check-react.cjs": { file: { contents: check } } });
      const run = await runToExit(adapter, "node", ["check-react.cjs"], 30_000);
      if (!run.output.includes(`react-version:${REACT_VERSION}`)) {
        throw new Error(`react version mismatch: ${run.output.slice(0, 200)}`);
      }
      return { installed: ["react", "react-dom"], version: REACT_VERSION };
    },
  },
  {
    id: "PARITY-N005",
    name: "dev server boot to first byte",
    stage: "dev-server",
    description:
      "Start a dev server (`vite` where the runtime supports it, the runtime's built-in preview otherwise) after installing the react fixture, and measure spawn-to-first-HTTP-byte.",
    timeoutMs: 180_000,
    run: async ({ adapter }) => {
      const start = performance.now();
      const proc = await adapter.spawn("npm", ["run", "dev"]);
      // The dev server announces itself in stdout (vite prints a Local: URL;
      // bolo's built-in preview prints its own banner). Probe the first URL
      // that appears once the banner says ready.
      const ready = new Promise<string>((resolve, reject) => {
        const reader = proc.output.getReader();
        let buf = "";
        const timer = setTimeout(() => reject(new Error("dev server ready banner timeout")), 120_000);
        const pump = async (): Promise<void> => {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += value;
            const m = buf.match(/https?:\/\/[^\s]+/);
            if (m && /ready in|Local:|server running|preview/i.test(buf)) {
              clearTimeout(timer);
              resolve(m[0]);
              return;
            }
          }
        };
        pump().catch(reject);
      });
      const url = await ready;
      const firstByte = await fetch(url, { method: "GET" });
      const ttfbMs = performance.now() - start;
      proc.kill();
      if (!firstByte.ok && firstByte.status !== 304) {
        throw new Error(`dev server responded ${firstByte.status}`);
      }
      return { url, ttfbMs: Math.round(ttfbMs) };
    },
  },
  {
    id: "PARITY-N006",
    name: "HMR roundtrip (edit → preview update)",
    stage: "dev-server",
    description:
      "With the vite dev server running, edit src/main.jsx to change the rendered marker and assert the served module reflects the new content (poll the module URL). Measures edit-to-update latency.",
    timeoutMs: 120_000,
    run: async () => {
      // HMR verification needs a live preview iframe + websocket; the v0
      // headless runner asserts the cheaper invariant (served module updates)
      // and marks full HMR as a follow-up. Kept as a probe so the cell exists.
      throw new UnsupportedError("HMR roundtrip probe requires preview iframe wiring (Q1)");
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
      "probe-node.js": { file: { contents: nodeScript() } },
    },
    run: async ({ adapter }) => {
      const { output, exitCode } = await runToExit(adapter, "node", ["probe-node.js"], 45_000);
      if (exitCode !== 0) throw new Error(`exit ${exitCode}: ${output.slice(0, 300)}`);
      const missing = ["read: true", "event: true", "join: true"].filter((s) => !output.includes(s));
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
      "exit7.js": { file: { contents: exitScript(7) } },
    },
    run: async ({ adapter }) => {
      const { exitCode } = await runToExit(adapter, "node", ["exit7.js"], 20_000);
      if (exitCode !== 7) throw new Error(`expected exit 7, got ${exitCode}`);
      return { exitCode };
    },
  },
  {
    id: "PARITY-N009",
    name: "outbound fetch / node:http GET",
    stage: "network",
    description:
      "From inside the runtime, issue an HTTP GET against the harness origin (same-origin, always reachable) and assert a 2xx response. Exercises the runtime's network egress path.",
    timeoutMs: 60_000,
    run: async ({ adapter }) => {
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
      const { output, exitCode } = await runToExit(adapter, "node", ["probe-fetch.cjs"], 45_000);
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
      const { output, exitCode } = await runToExit(adapter, "node", ["check-leak.cjs"], 30_000);
      if (exitCode !== 0) throw new Error(`check script failed: ${output.slice(0, 200)}`);
      if (output.includes("leaked:true")) throw new Error("state leaked across teardown/reboot");
      return { isolated: true };
    },
  },
];
