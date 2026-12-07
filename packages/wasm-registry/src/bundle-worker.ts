/**
 * Threaded WASI chains construct workers internally (`new Worker(url)`).
 * Worker construction is strictly same-origin, so when rolldown loads from a
 * CDN fallback (esm.sh) those constructions fail with a SecurityError. Module
 * workers may still *import* cross-origin modules under CORS, so cross-origin
 * construction is shimmed by wrapping the target in a same-origin blob module
 * that re-imports it. Installed before any rolldown import.
 */
const installCrossOriginWorkerShim = () => {
  const NativeWorker = globalThis.Worker;
  if (!NativeWorker || (NativeWorker as { __boloXOrigin?: boolean }).__boloXOrigin) return;
  const shim = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      const raw = String(url);
      let crossOrigin = false;
      try {
        crossOrigin = /^https?:/.test(raw) && new URL(raw).origin !== globalThis.location?.origin;
      } catch {
        /* keep */
      }
      if (crossOrigin) {
        const blob = new Blob([`import ${JSON.stringify(raw)};`], { type: "text/javascript" });
        super(URL.createObjectURL(blob), { ...options, type: "module" });
      } else {
        super(url, options);
      }
    }
  };
  (shim as unknown as { __boloXOrigin: boolean }).__boloXOrigin = true;
  globalThis.Worker = shim as unknown as typeof Worker;
};
installCrossOriginWorkerShim();

const bcPost = (m: string) => {
  try {
    new BroadcastChannel("wedgebc").postMessage(m);
  } catch {
    /* no-op */
  }
};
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
import { createUsage, bundleEntry, type BundleEntryResult } from "./bundle.js";

/** Minimal sync vfs backed by a flat path→contents snapshot plus link edges. */
const snapshotVfs = (
  files: Record<string, string | Uint8Array>,
  dirs: string[],
  links?: Record<string, string>,
) => {
  const dirSet = new Set(dirs);
  const fileSet = new Set(Object.keys(files));
  // Symlinks survive the snapshot as edges: materializing them as copies would
  // collapse the multi-version store semantics the links exist to express
  // (issue #390). Resolution substitutes link prefixes iteratively, covering
  // both intermediate segments (`/node_modules/pkg/index.js` where `pkg` is a
  // link) and chains.
  const linkMap = new Map(Object.entries(links ?? {}));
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
  const resolveLinks = (p: string): string => {
    let current = norm(p);
    for (let iter = 0; iter < 40; iter++) {
      const parts = current.split("/").filter(Boolean);
      let substituted = false;
      let prefix = "";
      for (let i = 0; i < parts.length; i++) {
        prefix += "/" + parts[i];
        const target = linkMap.get(prefix);
        if (target !== undefined) {
          const rest = parts.slice(i + 1).join("/");
          current = norm(target + (rest ? "/" + rest : ""));
          substituted = true;
          break;
        }
      }
      if (!substituted) return current;
    }
    return current;
  };
  const isPresent = (n: string) => fileSet.has(n) || dirSet.has(n) || n === "/";
  const stat = (p: string) => {
    const n = resolveLinks(p);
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
  // lstat does not follow the final component: a symlink path itself reports
  // as a link even though intermediate segments resolve normally.
  const lstat = (p: string) => {
    const n = norm(p);
    if (linkMap.has(n)) {
      return {
        isFile: () => false,
        isDirectory: () => false,
        isSymbolicLink: () => true,
        size: 0,
        mtimeMs: 0,
        mode: 0o120777,
      };
    }
    return stat(p);
  };
  const hot = {
    existsSync: (p: string) => {
      const n = norm(p);
      if (linkMap.has(n)) return true;
      return isPresent(resolveLinks(p));
    },
    readFileSync: (p: string, encoding?: string) => {
      const n = resolveLinks(p);
      if (!fileSet.has(n)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
      return files[n];
    },
    realpathSync: (p: string) => resolveLinks(p),
    readlinkSync: (p: string) => {
      const n = norm(p);
      const target = linkMap.get(n);
      if (target === undefined)
        throw Object.assign(new Error(`EINVAL: not a symlink: ${p}`), { code: "EINVAL" });
      return target;
    },
    statSync: stat,
    lstatSync: lstat,
    readdirSync: (p: string) => {
      const n = resolveLinks(p);
      const prefix = n === "/" ? "/" : n + "/";
      const children = new Set<string>();
      const collect = (f: string) => {
        if (f.startsWith(prefix)) {
          const rest = f.slice(prefix.length);
          const first = rest.split("/")[0];
          if (first) children.add(first);
        }
      };
      for (const f of fileSet) collect(f);
      for (const d of dirSet) collect(d);
      for (const l of linkMap.keys()) collect(l);
      return [...children];
    },
  };
  return { hot } as never;
};

/** Rebuilds an object with the same typeof-shape as the serialized skeleton. */
const materializeShape = (shape: unknown): unknown => {
  if (shape === "function") return () => undefined;
  if (shape && typeof shape === "object" && !Array.isArray(shape)) {
    const record = shape as Record<string, unknown>;
    if (record.__fnShape) {
      // Class-shaped functions must materialize as real classes: the shim
      // module emission checks `isClassValue` (a toString probe) to decide
      // whether exports need the `__bc_callCompat` legacy-subclass wrapper,
      // and an arrow function would silently skip it.
      const fn = (record.__classShape ? class {} : () => undefined) as unknown as Record<
        string,
        unknown
      >;
      for (const [k, v] of Object.entries(record)) {
        if (k !== "__fnShape" && k !== "__classShape") fn[k] = materializeShape(v);
      }
      return fn;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) out[k] = materializeShape(v);
    return out;
  }
  return shape;
};

export interface BundleWorkerJob {
  entry: string;
  cwd: string;
  cjsInterop?: "native" | "convert";
  files: Record<string, string | Uint8Array>;
  dirs: string[];
  links?: Record<string, string>;
  shimShapes: Record<string, unknown>;
  preferLocalBundler?: boolean;
  rolldownBrowserUrl?: string;
}

const run = async (job: BundleWorkerJob): Promise<BundleEntryResult> => {
  bcPost("[bw] job received " + job.entry + " " + Object.keys(job.files).length + " files");
  if (job.preferLocalBundler) {
    globalThis.__preferLocalBundler = true;
    globalThis.__preferLocalRolldown = true;
    globalThis.__preferLocalOxc = true;
  }
  if (job.rolldownBrowserUrl) globalThis.__rolldownBrowserUrl = job.rolldownBrowserUrl;
  const vfs = snapshotVfs(job.files, job.dirs, job.links);
  const shimObjects = new Map<string, Record<string, unknown>>();
  const getShim = (builtin: string) => {
    if (!shimObjects.has(builtin)) {
      const shape = job.shimShapes[builtin];
      if (shape === undefined) return undefined;
      shimObjects.set(builtin, materializeShape(shape) as Record<string, unknown>);
    }
    return shimObjects.get(builtin);
  };
  bcPost("[bw] vfs ready, bundling");
  // Usage is always collected — it serializes back with the result at
  // negligible cost and feeds the feature-usage matrix (see
  // docs/internal/feature-usage-tracking.md).
  const usage = createUsage();
  const out = await bundleEntry(job.entry, {
    vfs,
    cwd: job.cwd,
    cjsInterop: job.cjsInterop,
    getShim,
    usage,
  });
  bcPost("[bw] bundle done");
  return out;
};

let __jobStarted = false;
let __chunkFiles: Record<string, string | Uint8Array> | null = null;
let __chunksSeen = new Set<number>();
let __pendingMeta: Omit<BundleWorkerJob, "files"> | null = null;

// Inverse of the host-side packing: index JSON header then utf8 payload slices.
const unpackFiles = (packed: ArrayBuffer): Record<string, string | Uint8Array> => {
  const view = new Uint8Array(packed);
  const indexLen = new DataView(packed).getUint32(0, true);
  const decoder = new TextDecoder();
  const index = JSON.parse(decoder.decode(view.subarray(4, 4 + indexLen))) as Record<
    string,
    [number, number, number?]
  >;
  const base = 4 + indexLen;
  const files: Record<string, string | Uint8Array> = {};
  for (const [path, [offset, length, binary]] of Object.entries(index)) {
    const slice = view.subarray(base + offset, base + offset + length);
    files[path] = binary ? new Uint8Array(slice) : decoder.decode(slice);
  }
  return files;
};
bcPost("[bw] worker eval");
self.addEventListener("message", (event: MessageEvent) => {
  if ((event.data as { ping?: boolean }).ping) {
    bcPost("[bw] ping received");
    return;
  }
  if ((event.data as { tiny?: number }).tiny) {
    bcPost("[bw] tiny received");
    return;
  }
  const data = event.data as Record<string, unknown>;
  // Chunked transfer protocol: large trees exceed structured-clone memory
  // limits in a single message, so the host posts metadata first and file
  // contents in bounded chunks. A fresh meta resets accumulation, which makes
  // host reposts idempotent under FIFO ordering.
  if (data.meta) {
    __pendingMeta = data.meta as Omit<BundleWorkerJob, "files">;
    __chunkFiles = null;
    __chunksSeen = new Set();
    bcPost("[bw] meta received");
    return;
  }
  if (data.packed instanceof ArrayBuffer) {
    if (!__pendingMeta) return;
    if (__jobStarted) {
      (self as unknown as Worker).postMessage({ ack: true });
      return;
    }
    // Chunked transfer: accumulate unpacked files per chunk — no single
    // giant contiguous buffer ever exists on either side, which is what
    // killed astro-scale trees with "Array buffer allocation failed".
    const expected = (__pendingMeta as { packedChunks?: number }).packedChunks ?? 1;
    const index = (data.chunkIndex as number | undefined) ?? 0;
    if (!__chunkFiles) __chunkFiles = {};
    Object.assign(__chunkFiles, unpackFiles(data.packed));
    __chunksSeen.add(index);
    if (__chunksSeen.size < expected) {
      bcPost("[bw] chunk " + (index + 1) + "/" + expected);
      return;
    }
    __jobStarted = true;
    const files = __chunkFiles;
    bcPost("[bw] job assembled " + Object.keys(files).length + " files");
    (self as unknown as Worker).postMessage({ ack: true });
    const job = { ...__pendingMeta, files } as BundleWorkerJob;
    startJob(job);
    return;
  }
  // Legacy unchunked single-message job (small payloads / direct posts).
  if (typeof data.entry === "string" && data.files) {
    if (__jobStarted) {
      (self as unknown as Worker).postMessage({ ack: true });
      return;
    }
    __jobStarted = true;
    bcPost("[bw] job received direct");
    (self as unknown as Worker).postMessage({ ack: true });
    startJob(event.data as BundleWorkerJob);
    return;
  }
  if (__jobStarted) {
    (self as unknown as Worker).postMessage({ ack: true });
    return;
  }
  __jobStarted = true;
  bcPost("[bw] msg received keys:" + Object.keys(event.data || {}).length);
  (self as unknown as Worker).postMessage({ ack: true });
  const job = event.data as BundleWorkerJob;
  startJob(job);
});

function startJob(job: BundleWorkerJob) {
  try {
    run(job).then(
      (result) => {
        (self as unknown as Worker).postMessage({ ok: true, result });
      },
      (error) => {
        const err = error as Error;
        bcPost("[bw] run error: " + String(err && err.message ? err.message : error).slice(0, 200));
        (self as unknown as Worker).postMessage({
          ok: false,
          error:
            String(err && err.message ? err.message : error) +
            "\n" +
            String(err && err.stack ? err.stack : "").slice(0, 500),
        });
      },
    );
  } catch (syncErr) {
    bcPost("[bw] sync error: " + String(syncErr).slice(0, 200));
    (self as unknown as Worker).postMessage({ ok: false, error: "sync: " + String(syncErr) });
  }
}

// Handshake: module-worker message queuing is unreliable in practice,
// so the host waits for this signal before posting the job.
(self as unknown as Worker).postMessage({ ready: true });
