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
  if (typeof value === "function") {
    // Function-valued shims (events IS EventEmitter) carry their export keys
    // as own properties — a bare "function" marker would drop them all.
    const keys = Object.keys(value as unknown as Record<string, unknown>);
    let isClass = false;
    try {
      isClass = /^class[\s{]/.test(Function.prototype.toString.call(value));
    } catch {
      /* keep */
    }
    if ((keys.length === 0 && !isClass) || depth > 5)
      return isClass ? { __fnShape: true, __classShape: true } : "function";
    const out: Record<string, unknown> = { __fnShape: true };
    if (isClass) out.__classShape = true;
    for (const k of keys) {
      const child = shimShape((value as unknown as Record<string, unknown>)[k], depth + 1);
      if (child !== undefined) out[k] = child;
      else out[k] = "value";
    }
    return out;
  }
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
export const snapshotVfsTree = async (
  vfs: VfsBus,
): Promise<{
  files: Record<string, string | Uint8Array>;
  dirs: string[];
  links: Record<string, string>;
}> => {
  const files: Record<string, string | Uint8Array> = {};
  const dirs: string[] = [];
  // Symlinks are preserved as links rather than materialized copies: copying
  // content to the symlink path collapses the pnpm-style store's multi-version
  // semantics — a flat-hoisted wrong-version copy then shadows the correct
  // per-package sibling edge, because realpath canonicalization has nothing
  // left to canonicalize (issue #390).
  const links: Record<string, string> = {};
  const visited = new Set<string>();
  let opsSinceYield = 0;
  const maybeYield = async () => {
    // Large trees (vite-class dependency graphs, tens of thousands of files)
    // keep the host main thread busy for seconds without these yields — the
    // page must stay responsive while the snapshot is built.
    if (++opsSinceYield >= 400) {
      opsSinceYield = 0;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const walk = async (dir: string, depth: number): Promise<void> => {
    // Symlinked node_modules trees contain cycles — canonicalize and skip
    // already-visited directories, and cap depth as a final guard.
    // Cycle guard: symlinked trees (pnpm-style stores) create loops, so
    // bound recursion depth instead of realpath-deduping — module resolution
    // needs entries materialized at their logical (symlink) paths.
    if (depth > 24) return;
    void visited;
    dirs.push(dir);
    let entries: string[];
    try {
      entries = (vfs.hot as { readdirSync: (p: string) => string[] }).readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = dir === "/" ? "/" + name : dir + "/" + name;
      // lstat first: a symlink is recorded as a link edge and its target is
      // reached through the store's own real directories, never copied here.
      try {
        const lst = (
          vfs.hot as unknown as { lstatSync: (p: string) => { isSymbolicLink: () => boolean } }
        ).lstatSync(full);
        if (lst.isSymbolicLink()) {
          try {
            links[full] = (
              vfs.hot as unknown as { readlinkSync: (p: string) => string }
            ).readlinkSync(full) as string;
          } catch {
            /* unreadable link target — skip */
          }
          continue;
        }
      } catch {
        continue;
      }
      let isDir = false;
      try {
        isDir = vfs.hot.statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) await walk(full, depth + 1);
      else {
        // Dead weight that is never a resolution target in runtime bundling:
        // sourcemaps (often larger than the sources they describe), type
        // declarations (the types condition is not part of Node resolution),
        // docs/changelogs/licenses, and native binaries (unusable in-browser —
        // the load hook stubs them anyway). Large trees carry several-fold
        // their useful size in these, which is what pushed nuxt-scale trees
        // past the tab memory ceiling.
        const base = name.toLowerCase();
        if (
          base.endsWith(".map") ||
          base.endsWith(".d.ts") ||
          base.endsWith(".d.mts") ||
          base.endsWith(".d.cts") ||
          base.endsWith(".node") ||
          base.endsWith(".md") ||
          base.endsWith(".txt") ||
          base.startsWith("license") ||
          base.startsWith("changelog") ||
          base.startsWith("authors") ||
          base === "contributors" ||
          base.endsWith(".coffee")
        ) {
          continue;
        }
        try {
          const raw = vfs.hot.readFileSync(full) as unknown;
          if (typeof raw === "string") {
            files[full] = raw;
          } else {
            // Preserve binaries byte-for-byte: lossy UTF-8 decoding of wasm
            // artifacts both corrupts them and inflates memory several-fold,
            // which is what made large trees exceed the tab's memory ceiling.
            const bytes = raw as Uint8Array;
            try {
              files[full] = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            } catch {
              files[full] = bytes;
            }
          }
        } catch {
          // Unreadable leaves are skipped — the bundler only reads module contents.
        }
      }
      await maybeYield();
    }
  };
  await walk("/", 0);
  return { files, dirs, links };
};

// Pack a file map into a single transferable ArrayBuffer:
// [4-byte little-endian index JSON length][index JSON][concatenated utf8 bytes]
// where the index maps each path to [byteOffset, byteLength] in the payload.
const packFiles = (files: Record<string, string | Uint8Array>): ArrayBuffer => {
  const encoder = new TextEncoder();
  const index: Record<string, [number, number, number?]> = {};
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (const [path, contents] of Object.entries(files)) {
    const isBinary = typeof contents !== "string";
    const bytes = isBinary ? (contents as Uint8Array) : encoder.encode(contents as string);
    parts.push(bytes);
    index[path] = isBinary ? [offset, bytes.byteLength, 1] : [offset, bytes.byteLength];
    offset += bytes.byteLength;
  }
  const indexBytes = encoder.encode(JSON.stringify(index));
  const total = 4 + indexBytes.byteLength + offset;
  const out = new ArrayBuffer(total);
  const view = new Uint8Array(out);
  new DataView(out).setUint32(0, indexBytes.byteLength, true);
  view.set(indexBytes, 4);
  let pos = 4 + indexBytes.byteLength;
  for (const bytes of parts) {
    view.set(bytes, pos);
    pos += bytes.byteLength;
  }
  return out;
};

/**
 * Pack files into bounded-size packed buffers (same per-chunk wire format as
 * packFiles). Large trees die when packed into one contiguous ArrayBuffer —
 * the browser refuses the single giant allocation. 8 MiB chunks keep every
 * allocation small while staying few enough for message overhead to vanish.
 */
const packFilesChunked = (
  files: Record<string, string | Uint8Array>,
  maxChunkBytes = 8 * 1024 * 1024,
): ArrayBuffer[] => {
  const encoder = new TextEncoder();
  const chunks: ArrayBuffer[] = [];
  let group: Record<string, string | Uint8Array> = {};
  let groupBytes = 0;
  const flush = () => {
    if (Object.keys(group).length > 0) chunks.push(packFiles(group));
    group = {};
    groupBytes = 0;
  };
  for (const [path, contents] of Object.entries(files)) {
    const size =
      typeof contents === "string" ? encoder.encode(contents).byteLength : contents.byteLength;
    if (groupBytes + size > maxChunkBytes && groupBytes > 0) flush();
    group[path] = contents;
    groupBytes += size;
  }
  flush();
  return chunks;
};

export const bundleEntryOffthread = async (
  entry: string,
  options: BundleEntryOffthreadOptions,
): Promise<BundleEntryResult> => {
  const bcp = (m: string) => {
    try {
      new BroadcastChannel("wedgebc").postMessage(m);
    } catch {
      /* noop */
    }
  };
  bcp("[off] snapshot start");
  const t0 = Date.now();
  const { files, dirs, links } = await snapshotVfsTree(options.vfs);
  bcp(
    "[off] snapshot done " +
      Object.keys(files).length +
      " files " +
      dirs.length +
      " dirs " +
      (Date.now() - t0) +
      "ms",
  );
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
    links,
    shimShapes,
    preferLocalBundler: globalThis.__preferLocalBundler ?? false,
    rolldownBrowserUrl: globalThis.__rolldownBrowserUrl,
  };
  const timeoutMs = options.timeoutMs ?? 180000;
  return await new Promise<BundleEntryResult>((resolve, reject) => {
    // `new Worker(new URL(..., import.meta.url))` is the pattern vite/rolldown
    // detects at build time: it emits bundle-worker as its own chunk next to
    // the hashed entry chunks. The previous string-replace on import.meta.url
    // produced `/_astro/bundle-worker.js`, a file the bundler never emits, so
    // production workers 404'd into HTML and every bundle failed with
    // "bundling worker error" (issue #263). In dev and in raw dist/ layouts
    // the URL resolves to the sibling bundle-worker.js on disk, same as
    // runtime-worker.ts / node-process.ts. The constructor must stay inline —
    // assigning the URL to a variable first makes the bundler emit the raw
    // file as a static asset instead of a bundled worker chunk.
    bcp(
      "[off] ctx: window=" +
        typeof window +
        " document=" +
        typeof document +
        " self=" +
        typeof self +
        " isSecureCtx=" +
        (typeof self !== "undefined" && self.isSecureContext),
    );
    const worker = new Worker(new URL("./bundle-worker.js", import.meta.url), {
      type: "module",
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error("off-thread bundling timed out"));
    }, timeoutMs);
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        ok?: boolean;
        result?: BundleEntryResult;
        error?: string;
        ready?: boolean;
        ack?: boolean;
      };
      // Ignore lifecycle messages (ready handshake, ack) — only result
      // messages carry the ok boolean.
      if (typeof data.ok !== "boolean") return;
      clearTimeout(timer);
      worker.terminate();
      if (data.ok && data.result) resolve(data.result);
      else reject(new Error(data.error ?? "off-thread bundling failed"));
    };
    worker.onerror = (event) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(event.message ?? "bundling worker error"));
    };
    // Wait for the worker's ready handshake before posting — module workers
    // can silently drop messages that arrive during evaluation.
    const postJob = () => {
      if (!(globalThis as { __offPings?: boolean }).__offPings) {
        (globalThis as { __offPings?: boolean }).__offPings = true;
      }
      try {
        worker.postMessage({ tiny: 1 });
        bcp("[off] tiny posted");
      } catch (e) {
        bcp("[off] tiny post error " + String(e).slice(0, 80));
      }
      bcp("[off] posting job");
      try {
        try {
          structuredClone(job);
        } catch (cloneErr) {
          for (const key of Object.keys(job)) {
            try {
              structuredClone((job as unknown as Record<string, unknown>)[key]);
            } catch {
              bcp("[off] UNCLONEABLE key: " + key);
            }
          }
          bcp("[off] clone error: " + String(cloneErr).slice(0, 120));
        }
        // Binary-packed transfer: even chunked object posts serialize
        // synchronously on the main thread, which hangs large trees (vite-class
        // graphs are tens of MB of source). Packing once into a transferable
        // ArrayBuffer hands the bytes to the worker with zero structured-clone
        // serialization cost.
        const { files: _files, ...meta } = job;
        const packedChunks = packFilesChunked(job.files);
        worker.postMessage({
          meta: {
            ...meta,
            packedByteLength: packedChunks.reduce((n, b) => n + b.byteLength, 0),
            packedChunks: packedChunks.length,
          },
        });
        packedChunks.forEach((buf, chunkIndex) =>
          worker.postMessage({ packed: buf, chunkIndex }, [buf]),
        );
        bcp("[off] job posted in " + packedChunks.length + " chunks");
        return true;
      } catch (err) {
        bcp("[off] post failed: " + String(err).slice(0, 120));
        clearTimeout(timer);
        worker.terminate();
        reject(err instanceof Error ? err : new Error(String(err)));
        return false;
      }
    };
    let acked = false;
    let jobPosted = false;
    const tryPost = () => {
      if (!jobPosted) {
        jobPosted = postJob();
      }
    };
    const repostIv = setInterval(() => {
      if (acked) {
        clearInterval(repostIv);
        return;
      }
      if (jobPosted) {
        try {
          const { files: _files2, ...meta2 } = job;
          const repackedChunks = packFilesChunked(job.files);
          worker.postMessage({
            meta: {
              ...meta2,
              packedByteLength: repackedChunks.reduce((n, b) => n + b.byteLength, 0),
              packedChunks: repackedChunks.length,
            },
          });
          repackedChunks.forEach((buf, chunkIndex) =>
            worker.postMessage({ packed: buf, chunkIndex }, [buf]),
          );
          bcp("[off] repost");
        } catch {
          /* noop */
        }
      }
    }, 1000);
    worker.addEventListener("message", (event) => {
      if ((event.data as { ack?: boolean }).ack) {
        acked = true;
        clearInterval(repostIv);
      }
    });
    worker.addEventListener("message", (event) => {
      if ((event.data as { ready?: boolean }).ready) tryPost();
    });
    // If ready never comes (e.g. messages actually do queue), post anyway
    // after a grace period so correct implementations don't deadlock.
    setTimeout(tryPost, 5000);
  });
};
