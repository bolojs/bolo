/**
 * WebContainer adapter — drives the public `@webcontainer/api` surface
 * (`WebContainer.boot` / `mount` / `spawn` / `on('server-ready')`). Requires
 * cross-origin isolation (COOP/COEP), which the harness vite config sends.
 */
import { WebContainer, type FileSystemTree, type WebContainerProcess } from "@webcontainer/api";
import type { ProcHandle, RuntimeAdapter } from "../types.js";
import { UnsupportedError } from "../types.js";

/** WC's `process.output` already merges stdout+stderr; pass it through. */
const passthrough = (proc: WebContainerProcess): ReadableStream<string> => proc.output;

/**
 * WebContainer.mount() wants a nested FileSystemTree; the harness uses a
 * flat path-keyed tree. Convert, preserving directory nodes.
 *
 * WC's mount() is relative to `WebContainer.workdir` (the per-boot random
 * /home/<id> dir), which is exactly the adapter-root contract — keys stay
 * as-is, and absolute probe paths use adapter.root = wc.workdir.
 */
const toNestedTree = (tree: Record<string, unknown>): FileSystemTree => {
  const root: FileSystemTree = {};
  for (const [path, node] of Object.entries(tree)) {
    const parts = path.split("/").filter(Boolean);
    let cursor: FileSystemTree = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      const existing = cursor[part];
      if (existing && "directory" in existing) {
        cursor = existing.directory;
      } else {
        const dir: { directory: FileSystemTree } = { directory: {} };
        cursor[part] = dir;
        cursor = dir.directory;
      }
    }
    cursor[parts[parts.length - 1]] = node as FileSystemTree[string];
  }
  return root;
};

export const createWebContainerAdapter = (): RuntimeAdapter => {
  let wc: WebContainer | null = null;
  let announcedUrl: string | null = null;
  let rootDir = "";

  const adapter: RuntimeAdapter = {
    id: "webcontainer",
    // WC's workdir is /home/<random-id> per boot; resolved by boot() via pwd.
    get root() {
      return rootDir;
    },
    devServerMode: "spawned",
    hmrMode: "module",
    boot: async () => {
      // WebContainer.boot() rejects outside a cross-origin-isolated page —
      // report that as unsupported so the cell explains itself.
      if (typeof crossOriginIsolated !== "undefined" && !crossOriginIsolated) {
        throw new UnsupportedError("page is not cross-origin isolated (COOP/COEP missing)");
      }
      wc = await WebContainer.boot();
      wc.on("server-ready", (_port, url) => {
        announcedUrl = url;
      });
      // The workdir is /home/<random>; the API exposes it directly.
      rootDir = wc.workdir;
    },
    mount: async (tree) => {
      if (!wc) throw new Error("WebContainerAdapter: boot() must resolve before mount()");
      await wc.mount(toNestedTree(tree));
    },
    spawn: async (cmd, args) => {
      if (!wc) throw new Error("WebContainerAdapter: boot() must resolve before spawn()");
      // A fresh dev-server spawn must not reuse a server-ready announcement
      // from a prior probe whose process was already killed.
      if (cmd === "npm" && args[0] === "run" && args[1] === "dev") announcedUrl = null;
      const proc = await wc.spawn(cmd, args);
      const handle: ProcHandle = {
        output: passthrough(proc),
        exit: proc.exit,
        kill: () => {
          void proc.kill();
        },
      };
      return handle;
    },
    devServerUrl: () => {
      const current = wc;
      if (!current) return Promise.reject(new Error("WebContainerAdapter: not booted"));
      // server-ready fires once per server start; if the dev server announced
      // before this call (e.g. the probe already spawned `npm run dev`), the
      // listener below would wait forever. Cache the announcement.
      if (announcedUrl) {
        const base = announcedUrl.endsWith("/") ? announcedUrl : `${announcedUrl}/`;
        return Promise.resolve(`${base}index.html`);
      }
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error("webcontainer: no server-ready within 30s"));
        }, 30_000);
        const off = current.on("server-ready", (_port, url) => {
          clearTimeout(timer);
          off();
          announcedUrl = url;
          const base = url.endsWith("/") ? url : `${url}/`;
          resolve(`${base}index.html`);
        });
      });
    },
    teardown: async () => {
      const closing = wc;
      wc = null;
      await closing?.teardown();
    },
  };
  return adapter;
};
