/**
 * Dedicated bundling worker: runs `bundleEntry` off the main thread.
 *
 * The browser bundling pipeline intermittently freezes mid-resolution when it
 * runs on the main thread (the wedge documented in
 * docs/internal/vite-build-handoff.md): the main thread carries the vite-dev
 * module serving churn, HMR channels, vfs-bus traffic and UI work, and the
 * wasm/napi completion machinery deadlocks in that environment with a
 * near-deterministic per-page signature. Upstream reproductions of the same
 * bundling inside a dedicated worker pass consistently, so production
 * bundling moves here regardless of the outstanding root-cause work — a
 * busy main thread is architecturally the wrong place for a multi-hundred-
 * millisecond WASM build anyway.
 *
 * Protocol: the host posts one job message; the worker answers with the
 * bundle result or the error. The worker is single-use — wedges can leak
 * wasm instances, so every job gets a fresh worker and the host terminates
 * it after the answer.
 */
import { bundleEntry, type BundleEntryResult } from "./bundle.js";

/** Minimal sync vfs backed by a flat path→contents snapshot. */
const snapshotVfs = (files: Record<string, string>, dirs: string[]) => {
  const dirSet = new Set(dirs);
  const fileSet = new Set(Object.keys(files));
  const norm = (p: string) => {
    const parts = p.split("/");
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part);
    }
    return "/" + out.join("/");
  };
  const stat = (p: string) => {
    const n = norm(p);
    const isFile = fileSet.has(n);
    const isDir = dirSet.has(n) || n === "/";
    if (!isFile && !isDir) throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
    return {
      isFile: () => isFile,
      isDirectory: () => isDir,
      isSymbolicLink: () => false,
      size: isFile ? files[n].length : 0,
      mtimeMs: 0,
      mode: isFile ? 0o100644 : 0o40755,
    };
  };
  const hot = {
    existsSync: (p: string) => fileSet.has(norm(p)) || dirSet.has(norm(p)) || norm(p) === "/",
    readFileSync: (p: string, encoding?: string) => {
      const n = norm(p);
      if (!fileSet.has(n)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
      return files[n];
    },
    realpathSync: (p: string) => norm(p),
    statSync: stat,
    lstatSync: stat,
    readdirSync: (p: string) => {
      const n = norm(p);
      const prefix = n === "/" ? "/" : n + "/";
      const children = new Set<string>();
      for (const f of fileSet) {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          const first = rest.split("/")[0];
          if (first) children.add(first);
        }
      }
      for (const d of dirSet) {
        if (d.startsWith(prefix)) {
          const rest = d.slice(prefix.length);
          const first = rest.split("/")[0];
          if (first) children.add(first);
        }
      }
      return [...children];
    },
  };
  return { hot } as never;
};

/** Rebuilds an object with the same typeof-shape as the serialized skeleton. */
const materializeShape = (shape: unknown): unknown => {
  if (shape === "function") return () => undefined;
  if (shape && typeof shape === "object" && !Array.isArray(shape)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(shape as Record<string, unknown>)) out[k] = materializeShape(v);
    return out;
  }
  return shape;
};

export interface BundleWorkerJob {
  entry: string;
  cwd: string;
  cjsInterop?: "native" | "convert";
  files: Record<string, string>;
  dirs: string[];
  shimShapes: Record<string, unknown>;
  preferLocalBundler?: boolean;
  rolldownBrowserUrl?: string;
}

const run = async (job: BundleWorkerJob): Promise<BundleEntryResult> => {
  if (job.preferLocalBundler) {
    globalThis.__preferLocalBundler = true;
    globalThis.__preferLocalRolldown = true;
    globalThis.__preferLocalOxc = true;
  }
  if (job.rolldownBrowserUrl) globalThis.__rolldownBrowserUrl = job.rolldownBrowserUrl;
  const vfs = snapshotVfs(job.files, job.dirs);
  const shimObjects = new Map<string, Record<string, unknown>>();
  const getShim = (builtin: string) => {
    if (!shimObjects.has(builtin)) {
      const shape = job.shimShapes[builtin];
      if (shape === undefined) return undefined;
      shimObjects.set(builtin, materializeShape(shape) as Record<string, unknown>);
    }
    return shimObjects.get(builtin);
  };
  return bundleEntry(job.entry, {
    vfs,
    cwd: job.cwd,
    cjsInterop: job.cjsInterop,
    getShim,
  });
};

self.addEventListener("message", (event: MessageEvent) => {
  const job = event.data as BundleWorkerJob;
  run(job).then(
    (result) => {
      (self as unknown as Worker).postMessage({ ok: true, result });
    },
    (error) => {
      (self as unknown as Worker).postMessage({
        ok: false,
        error: String(error && (error as Error).message ? (error as Error).message : error),
      });
    },
  );
});
