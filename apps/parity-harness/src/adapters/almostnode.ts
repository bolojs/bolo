/**
 * almostnode adapter — drives the public `almostnode` surface
 * (`createContainer` with vfs / run / npm). almostnode exposes a shell-level
 * `run(command)` rather than argv-style spawn, so the adapter adapts argv
 * pairs onto shell command strings. There is no kill primitive, so kills
 * resolve exit with -1 and long-running commands use the abort signal.
 */
import { createContainer, type ContainerOptions } from "almostnode";
import type { ProcHandle, RuntimeAdapter } from "../types.js";
import { UnsupportedError } from "../types.js";

type AlmostContainer = ReturnType<typeof createContainer>;

/** almostnode is main-thread only (no sandbox URL is wired in this harness). */
const containerOptions = (): ContainerOptions => ({
  cwd: "/",
});

export const createAlmostnodeAdapter = (): RuntimeAdapter => {
  let container: AlmostContainer | null = null;

  const adapter: RuntimeAdapter = {
    id: "almostnode",
    root: "",
    boot: async () => {
      container = createContainer(containerOptions());
    },
    mount: async (tree) => {
      if (!container) throw new Error("AlmostnodeAdapter: boot() must resolve before mount()");
      for (const [path, node] of Object.entries(tree)) {
        // almostnode's VirtualFS rejects relative paths ("invalid file name").
        const abs = path.startsWith("/") ? path : `/${path}`;
        if ("file" in node) {
          container.vfs.mkdirSync(abs.slice(0, abs.lastIndexOf("/")) || "/", { recursive: true });
          container.vfs.writeFileSync(
            abs,
            typeof node.file.contents === "string"
              ? node.file.contents
              : new TextDecoder().decode(node.file.contents),
          );
        } else {
          container.vfs.mkdirSync(abs, { recursive: true });
        }
      }
    },
    spawn: async (cmd, args) => {
      if (!container) throw new Error("AlmostnodeAdapter: boot() must resolve before spawn()");
      const controller = new AbortController();
      const chunks: string[] = [];
      let controller_!: ReadableStreamDefaultController<string>;
      const output = new ReadableStream<string>({
        start(c) {
          controller_ = c;
        },
      });
      const runPromise = container
        .run([cmd, ...args].join(" "), {
          signal: controller.signal,
          onStdout: (data) => {
            chunks.push(data);
            controller_.enqueue(data);
          },
          onStderr: (data) => {
            chunks.push(data);
            controller_.enqueue(data);
          },
        })
        .then(
          (result) => {
            controller_.close();
            return result.exitCode;
          },
          (err) => {
            try {
              controller_.enqueue(`almostnode run error: ${String(err)}\n`);
              controller_.close();
            } catch {
              /* already closed */
            }
            return 1;
          },
        );
      const handle: ProcHandle = {
        output,
        exit: runPromise,
        kill: () => {
          controller.abort();
        },
      };
      return handle;
    },
    devServerUrl: () =>
      Promise.reject(
        new UnsupportedError(
          "almostnode dev server requires ServiceWorker bridge wiring (not in harness v0)",
        ),
      ),
    teardown: async () => {
      container = null;
    },
  };
  return adapter;
};
