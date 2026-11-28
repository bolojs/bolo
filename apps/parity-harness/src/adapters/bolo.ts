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

  const adapter: RuntimeAdapter = {
    id: "bolo",
    root: "/home/parity",
    boot: async () => {
      container = await boot({ workdirName: "/home/parity" });
    },
    mount: async (tree) => {
      if (!container) throw new Error("BoloAdapter: boot() must resolve before mount()");
      await container.mount(toBoloTree(tree));
    },
    spawn: async (cmd, args) => {
      if (!container) throw new Error("BoloAdapter: boot() must resolve before spawn()");
      const proc = container.spawn(cmd, args);
      return { output: proc.output, exit: proc.exit, kill: () => proc.kill() };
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
