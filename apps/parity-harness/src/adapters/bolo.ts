/**
 * Bolo adapter — drives the published `@bolojs/runtime` surface only:
 * `boot()`, `container.mount()`, `container.spawn()`, `container.on('port'|'server-ready')`,
 * `container.fs`, `container.teardown()`. No repo-internal imports.
 */
import { boot, type BrowserContainer, type FileSystemTree } from "@bolojs/runtime";
import type { FileTree, RuntimeAdapter } from "../types.js";
import { UnsupportedError } from "../types.js";

/** Maps harness FileTree (root-anchored) to bolo's FileSystemTree. */
const toBoloTree = (tree: FileTree): FileSystemTree => {
  const out: FileSystemTree = {};
  for (const [key, node] of Object.entries(tree)) {
    out[key] = node as FileSystemTree[string];
  }
  return out;
};

export const createBoloAdapter = (): RuntimeAdapter => {
  let container: BrowserContainer | null = null;
  // The container's built-in vite preview server announces itself once, right
  // after boot() resolves (the runtime defers the emit by a macrotask so
  // post-boot listeners still see it). Keep the URL so devServerUrl() can
  // answer immediately instead of waiting for an event that already fired.
  let announcedUrl: string | null = null;

  const adapter: RuntimeAdapter = {
    id: "bolo",
    root: "/home/parity",
    devServerMode: "prestarted",
    hmrMode: "full-reload",
    boot: async () => {
      container = await boot({ workdirName: "/home/parity" });
      container.on("server-ready", (_port, url) => {
        announcedUrl = url;
      });
    },
    mount: async (tree) => {
      if (!container) throw new Error("BoloAdapter: boot() must resolve before mount()");
      // container.mount() joins each key onto the workdir, so keys must be
      // relative to the workdir root (no leading slash).
      const relative: FileTree = {};
      for (const [path, node] of Object.entries(tree)) {
        relative[path.replace(/^\/+/, "")] = node;
      }
      await container.mount(toBoloTree(relative));
    },
    spawn: async (cmd, args) => {
      if (!container) throw new Error("BoloAdapter: boot() must resolve before spawn()");
      const proc = container.spawn(cmd, args);
      return { output: proc.output, exit: proc.exit, kill: () => proc.kill() };
    },
    devServerUrl: () => {
      const current = container;
      if (!current) return Promise.reject(new Error("BoloAdapter: not booted"));
      if (announcedUrl) {
        const base = announcedUrl.endsWith("/") ? announcedUrl : `${announcedUrl}/`;
        return Promise.resolve(`${base}index.html`);
      }
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          unsubscribe();
          reject(new Error("bolo dev server: no server-ready within 30s"));
        }, 30_000);
        const unsubscribe = current.on("server-ready", (_port, url) => {
          clearTimeout(timer);
          unsubscribe();
          announcedUrl = url;
          const base = url.endsWith("/") ? url : `${url}/`;
          resolve(`${base}index.html`);
        });
      });
    },
    teardown: async () => {
      const closing = container;
      container = null;
      await closing?.teardown();
    },
  };
  return adapter;
};

/**
 * Lifecycle probes (PARITY-N010) need a second boot generation. bolo's
 * `boot()` is a singleton — a container exists at most once per page — so the
 * probe contract is satisfied sequentially: teardown clears the singleton and
 * the next boot() creates a fresh generation. If the second boot is attempted
 * while the first is still alive we surface it as unsupported rather than
 * mis-reporting a failure.
 */
export const assertBoloRebootable = async (adapter: RuntimeAdapter): Promise<void> => {
  if (adapter.id !== "bolo") return;
  void assertBoloRebootable;
  // boot() throws "A browser container is already running" if the previous
  // generation is alive; the probe treats that as an UnsupportedError path.
  try {
    await adapter.boot();
  } catch (err) {
    if (err instanceof Error && /already running/.test(err.message)) {
      throw new UnsupportedError(err.message);
    }
    throw err;
  }
};
