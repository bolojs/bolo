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

  return {
    id: "webcontainer",
    root: "/project",
    boot: async () => {
      // WebContainer.boot() rejects outside a cross-origin-isolated page —
      // report that as unsupported so the cell explains itself.
      if (typeof crossOriginIsolated !== "undefined" && !crossOriginIsolated) {
        throw new UnsupportedError("page is not cross-origin isolated (COOP/COEP missing)");
      }
      wc = await WebContainer.boot();
    },
    mount: async (tree) => {
      if (!wc) throw new Error("WebContainerAdapter: boot() must resolve before mount()");
      await wc.mount(toNestedTree(tree));
    },
    spawn: async (cmd, args) => {
      if (!wc) throw new Error("WebContainerAdapter: boot() must resolve before spawn()");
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
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error("webcontainer: no server-ready within 30s"));
        }, 30_000);
        const off = current.on("server-ready", (_port, url) => {
          clearTimeout(timer);
          off();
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
};
