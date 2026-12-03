/**
 * Host-side API for running `bundleEntry` inside a dedicated worker — see
 * `bundle-worker.ts` for why. The host serializes a snapshot of the vfs
 * subtree plus the shape of the node-builtin shims, spawns a single-use
 * worker, and awaits the bundle result.
 */
import type { VfsBus } from "@bolojs/fs";
import type { BundleEntryResult } from "./bundle.js";
import { NODE_BUILTIN_NAMES } from "./bundle.js";
import type { BundleWorkerJob } from "./bundle-worker.js";

export interface BundleEntryOffthreadOptions {
  readonly vfs: VfsBus;
  readonly cwd?: string;
  readonly cjsInterop?: "native" | "convert";
  readonly getShim?: (builtin: string) => Record<string, unknown> | undefined;
  /** Wall-clock deadline for the whole attempt; defaults to 180s. */
  readonly timeoutMs?: number;
}

/**
 * Deep-maps a shim object into a structured-cloneable typeof skeleton.
 * The bundler never calls shim functions or reads their values — it only
 * traverses properties and checks types (`resolveShim`), so the shape is
 * sufficient; the runtime expression still references the host realm's live
 * `globalThis.__browserContainers.shims`.
 */
const shimShape = (value: unknown, depth = 0): unknown => {
  if (typeof value === "function") return "function";
  if (!value || typeof value !== "object" || depth > 6) return undefined;
  if (Array.isArray(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const child = shimShape(v, depth + 1);
    if (child !== undefined) out[k] = child;
    else if (typeof v === "object" && v) out[k] = {};
    else if (typeof v !== "function") out[k] = "value";
  }
  return out;
};

/**
 * Serializes every file under the vfs into a flat path→contents map plus the
 * directory list. Package trees in the bundling lanes are single-digit
 * megabytes; structured clone transfers them in tens of milliseconds, which
 * is negligible next to the multi-second bundle itself.
 */
export const snapshotVfsTree = (vfs: VfsBus): { files: Record<string, string>; dirs: string[] } => {
  const files: Record<string, string> = {};
  const dirs: string[] = [];
  const walk = (dir: string) => {
    dirs.push(dir);
    let entries: string[];
    try {
      entries = (vfs.hot as { readdirSync: (p: string) => string[] }).readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = dir === "/" ? "/" + name : dir + "/" + name;
      let isDir = false;
      try {
        isDir = vfs.hot.statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) walk(full);
      else {
        try {
          files[full] = vfs.hot.readFileSync(full) as string;
        } catch {
          // Binary or unreadable leaves are skipped — the bundler only reads text modules.
        }
      }
    }
  };
  walk("/");
  return { files, dirs };
};

export const bundleEntryOffthread = async (
  entry: string,
  options: BundleEntryOffthreadOptions,
): Promise<BundleEntryResult> => {
  const { files, dirs } = snapshotVfsTree(options.vfs);
  const shimShapes: Record<string, unknown> = {};
  if (options.getShim) {
    for (const builtin of NODE_BUILTIN_NAMES) {
      const shim = options.getShim(builtin);
      if (shim) shimShapes[builtin] = shimShape(shim);
    }
  }
  const job: BundleWorkerJob = {
    entry,
    cwd: options.cwd ?? "/",
    cjsInterop: options.cjsInterop,
    files,
    dirs,
    shimShapes,
    preferLocalBundler: globalThis.__preferLocalBundler ?? false,
    rolldownBrowserUrl: globalThis.__rolldownBrowserUrl,
  };
  const timeoutMs = options.timeoutMs ?? 180000;
  return await new Promise<BundleEntryResult>((resolve, reject) => {
    const worker = new Worker(new URL("./bundle-worker.js", import.meta.url), { type: "module" });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error("off-thread bundling timed out"));
    }, timeoutMs);
    worker.onmessage = (event: MessageEvent) => {
      clearTimeout(timer);
      worker.terminate();
      const data = event.data as { ok: boolean; result?: BundleEntryResult; error?: string };
      if (data.ok && data.result) resolve(data.result);
      else reject(new Error(data.error ?? "off-thread bundling failed"));
    };
    worker.onerror = (event) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(event.message ?? "bundling worker error"));
    };
    worker.postMessage(job);
  });
};
