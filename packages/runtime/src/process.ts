import type { VfsBus } from "@bolojs/fs";
import type { Process, SpawnOptions } from "./container-types.js";
import type { ShellService } from "./shell-service.js";
import { joinShellArgs } from "./shell-words.js";
import type { RuntimeWorker } from "./runtime-worker.js";

export interface ProcessDeps {
  vfs: VfsBus;
  shell: ShellService;
  runtimeWorker: RuntimeWorker;
  httpShimOptions?: { onPortEvent?: (event: string, data: { port: number; url?: string }) => void };
}

let processCounter = 0;

/** Exit code reported when the ceiling fires. Mirrors SIGKILL semantics. */
const TIMEOUT_EXIT_CODE = 137;

export function createProcess(
  command: string,
  args: string[] = [],
  options: SpawnOptions = {},
  deps: ProcessDeps,
): Process {
  let closed = false;
  let aborted = false;
  const pid = ++processCounter;
  const tag = `proc-${pid}`;
  let resolveExit: (code: number) => void;
  const exit = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  let signalCode: string | null = null;

  // Exec ceiling. Node's `spawn(..., { timeout })` kills the child when the
  // deadline passes; the browser runtime needs the same guarantee, because a
  // program that never exits (a ref'd interval, a server that never listens)
  // keeps its worker alive forever: the worker keeps posting heartbeats, so
  // the missed-heartbeat watchdog never reclaims it, and the caller waits
  // forever. The ceiling is independent of process liveness by construction —
  // it is a plain timer on the caller's side.
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  const clearTimeoutTimer = () => {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    timeoutTimer = undefined;
  };

  const streamController: ReadableStreamDefaultController<string>[] = [];
  const stream = new ReadableStream<string>({
    start(controller) {
      streamController.push(controller);
      const enqueue = (data: string) => {
        if (!closed && !aborted) {
          controller.enqueue(data);
        }
      };
      const close = () => {
        if (!closed) {
          closed = true;
          controller.close();
        }
      };

      // All commands — including `runtime run` — go through the shell service,
      // which routes node/bun/runtime entries through the VFS-backed bundler
      // (bundleEntry) and live shim wiring in runNodeApp. Args are re-quoted
      // so a `spawn(cmd, args)` → join → re-parse round trip preserves arg
      // boundaries (e.g. `git commit -m "a b c"` reached through spawn).
      const fullCommand = joinShellArgs([command, ...args]);
      deps.shell
        .execute(fullCommand, {
          stdout: enqueue,
          stderr: enqueue,
          tag,
          env: options.env,
          terminal: options.terminal,
          pid,
        })
        .then((result) => {
          clearTimeoutTimer();
          if (!aborted) {
            resolveExit(result.exitCode);
          }
          close();
        })
        .catch((err) => {
          clearTimeoutTimer();
          if (!aborted) {
            enqueue(String(err instanceof Error ? err.message : err) + "\n");
            resolveExit(1);
          }
          close();
        });
    },
  });

  if (options.timeout !== undefined && options.timeout > 0) {
    timeoutTimer = setTimeout(() => {
      // Reclaim the worker and report the ceiling, so a caller waiting on
      // `exit` is released instead of hanging forever.
      aborted = true;
      signalCode = "SIGKILL";
      deps.shell.kill(tag);
      resolveExit(TIMEOUT_EXIT_CODE);
      if (!closed) {
        closed = true;
        // The output stream must close too: a caller draining it (the
        // compat harness reads the whole stream before awaiting `exit`)
        // would otherwise wait forever for more output.
        for (const controller of streamController) {
          try {
            controller.close();
          } catch {
            /* already closed or errored */
          }
        }
      }
    }, options.timeout);
  }

  const kill = (): void => {
    aborted = true;
    clearTimeoutTimer();
    signalCode = "SIGKILL";
    // Terminates this process's dedicated worker when the command is a node
    // app running under the process model — a real reclaim, including
    // synchronous infinite loops. Other commands share the shell and only
    // stop reporting output.
    deps.shell.kill(tag);
    if (!closed) {
      closed = true;
      // SIGKILL semantics: 128 + 9, same convention as the exec ceiling.
      resolveExit(137);
      // The output stream closes like the timeout path: a reader draining to
      // EOF (a terminal awaiting the prompt) is released even when nothing
      // killable was registered under the tag — the underlying command still
      // unwinds in the background with its output dropped by `aborted`.
      for (const controller of streamController) {
        try {
          controller.close();
        } catch {
          /* already closed or errored */
        }
      }
    }
  };

  const input = new WritableStream<Uint8Array | string>({
    // Returning the ack promise makes the stream wait for the guest worker
    // to consume each chunk — real backpressure on Process.input.
    write(chunk) {
      return deps.shell.writeInput(tag, chunk);
    },
    close() {
      deps.shell.endInput(tag);
    },
  });

  return {
    exit,
    output: stream,
    input,
    pid,
    kill,
    resize: (cols, rows) => deps.shell.resizeProcess(tag, cols, rows),
    signal: (sig) => {
      if (sig === "SIGKILL" || sig === "SIGSTOP") signalCode = sig;
      deps.shell.signalProcess(tag, sig);
    },
    get signalCode() {
      return signalCode;
    },
  };
}
