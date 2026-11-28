/**
 * WebContainer adapter — drives the public `@webcontainer/api` surface
 * (`WebContainer.boot` / `mount` / `spawn` / `on('server-ready')`). Requires
 * cross-origin isolation (COOP/COEP), which the harness vite config sends.
 */
import { WebContainer, type FileSystemTree, type WebContainerProcess } from "@webcontainer/api";
import type { ProcHandle, RuntimeAdapter } from "../types.js";
import { UnsupportedError } from "../types.js";

/** Combines a process's stdout+stderr into one stream (WC splits them). */
const mergeStreams = (proc: WebContainerProcess): ReadableStream<string> =>
  new ReadableStream<string>({
    start(controller) {
      const pump = async (reader: ReadableStreamDefaultReader<string>): Promise<void> => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          controller.enqueue(value);
        }
      };
      pump(proc.output.getReader()).catch(() => {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
      pump(proc.stderr.getReader()).catch(() => {
        /* merged stream closed by the stdout pump */
      });
    },
  });

export const createWebContainerAdapter = (): RuntimeAdapter => {
  let wc: WebContainer | null = null;

  return {
    id: "webcontainer",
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
      await wc.mount(tree as FileSystemTree);
    },
    spawn: async (cmd, args) => {
      if (!wc) throw new Error("WebContainerAdapter: boot() must resolve before spawn()");
      const proc = await wc.spawn(cmd, args);
      const handle: ProcHandle = {
        output: mergeStreams(proc),
        exit: proc.exit,
        kill: () => {
          void proc.kill();
        },
      };
      return handle;
    },
    teardown: async () => {
      const closing = wc;
      wc = null;
      await closing?.teardown();
    },
  };
};
