import type { VfsBus } from "@bolojs/fs";
import type { SWSandbox } from "@bolojs/sandbox";
import type { WasmRegistry, ShellService } from "@bolojs/node-runtime-shims";
import { getLogger } from "@bolojs/log/browser";
import { createRpcPeer, decodeOpCall, encodeOpResult, marshalError } from "./rpc.js";
import type { RpcPeer } from "./rpc.js";
import { createProcessOps } from "./remote-ops.js";
import type { OpDispatch } from "./remote-ops.js";
import { createSyncBuffer } from "./sync-channel.js";
import type { SyncServer } from "./sync-channel.js";
import type { ProcRunMessage, ProcWorkerMessage } from "./node-process-worker.js";
import type { RawBundleSourceMap } from "@bolojs/registry/bundle";

const logger = getLogger(["bolo", "runtime", "node-process"]);

/**
 * Main-side handle for one process worker. Owns the Worker, the rpc peer,
 * the op dispatch (vfs/sandbox/wasm/shell over the remote ops table), the
 * sync-channel registration, and the liveness watchdog. `kill()` terminates
 * the worker — a real reclaim, including synchronous infinite loops.
 */

export interface NodeProcessDeps {
  readonly pid: string;
  readonly vfs: VfsBus;
  readonly sandbox?: SWSandbox;
  readonly syncServer: SyncServer;
  /** Absolute URL path of the XHR sync endpoint (`<scope>__bolo_sync/<pid>`). */
  readonly xhrUrl: string;
  readonly wasmRegistry?: WasmRegistry;
  readonly shellService?: ShellService;
  readonly quiescenceCapMs?: number;
  /** SharedArrayBuffer size for the sync channel; 0 disables the SAB path. */
  readonly sabBytes?: number;
  /**
   * Spawn a worker thread / forked child as a sibling process worker.
   * Routed to the `thread.*` ops so code inside this process can call
   * `new Worker(...)` / `child_process.fork(...)`. Threads spawned here are
   * terminated when this process exits.
   */
  readonly spawnThread?: (
    spec: {
      filename?: string;
      code?: string;
      args?: readonly string[];
      env?: Record<string, string>;
      cwd?: string;
      workerData?: unknown;
      threadId?: number;
    },
    onMessage: (value: unknown) => void,
    onExit: (code: number) => void,
    onStdout?: (data: string) => void,
    onStderr?: (data: string) => void,
  ) => Promise<{ post(value: unknown): void; terminate(): void }>;
}

export interface NodeProcessRunOptions {
  code: string;
  filename: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /**
   * The bundle's source map (v3), when the code came from `bundleEntry`.
   *
   * The worker installs a source reader from it so `assert.ok(...)` can
   * report the falsy expression the way Node does — Node reads the caller's
   * source file, and a bundled program's frames all point at the bundle's
   * `blob:` URL (see node-process-worker.ts).
   */
  sourceMap?: RawBundleSourceMap;
  /** Present when this process runs a worker_threads thread. */
  thread?: { workerData?: unknown; threadId?: number };
  /** Attach a terminal (pty) to the process's stdio — see ProcRunMessage. */
  terminal?: { cols: number; rows: number };
  /** Numeric pid exposed as `process.pid` inside the guest. */
  numericPid?: number;
}

export interface NodeProcessCallbacks {
  onStdout?: (data: string) => void;
  onStderr?: (data: string) => void;
  onPortEvent?: (event: string, data: { port: number; url?: string }) => void;
}

const WATCHDOG_MS = 5000;
const MAX_MISSED_HEARTBEATS = 2;

export class NodeProcess {
  private worker: Worker | null = null;
  private rpc: RpcPeer | null = null;
  private dispatch: OpDispatch;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private missedHeartbeats = 0;
  private exited = false;
  private killed = false;

  onStdout: ((data: string) => void) | null = null;
  onStderr: ((data: string) => void) | null = null;
  onPortEvent: ((event: string, data: { port: number; url?: string }) => void) | null = null;
  /** Values the process posts up via `parentPort.postMessage`/`process.send`. */
  onThreadMessage: ((value: unknown) => void) | null = null;
  /**
   * `process.stdin.setRawMode`/`tty.*Stream.setRawMode` inside the guest —
   * the host flips its line discipline (pty) to match. Set from
   * `SpawnOptions.terminal.onRawMode`.
   */
  onRawMode: ((raw: boolean) => void) | null = null;
  /**
   * Signal that terminated this process when the host killed it
   * (`kill()`/SIGKILL-class termination reports "SIGKILL"); null for exits
   * the guest initiated itself.
   */
  signalCode: string | null = null;

  /** Threads this process spawned via the `thread.*` ops — killed on exit. */
  private readonly spawnedThreads = new Set<{ terminate(): void }>();
  /**
   * stdin backpressure: each STDIN message carries a seq the worker echoes
   * back as STDIN_ACK once the guest has consumed it. writeInput resolves on
   * the ack, so Process.input's WritableStream applies real backpressure
   * instead of queueing unboundedly in the message port.
   */
  private stdinSeq = 0;
  private readonly stdinAcks = new Map<number, () => void>();
  /** Ports announced open and not yet closed. A terminated worker cannot
   * report its own closes, so finish() synthesizes them for listeners. */
  private readonly openPorts = new Map<number, string | undefined>();

  readonly exit: Promise<number>;

  private resolveExit!: (code: number) => void;

  constructor(private deps: NodeProcessDeps) {
    this.exit = new Promise<number>((resolve) => {
      this.resolveExit = resolve;
    });
    this.dispatch = createProcessOps({
      vfs: deps.vfs,
      sandbox: deps.sandbox,
      wasmRegistry: deps.wasmRegistry,
      shellService: deps.shellService,
      threads: deps.spawnThread
        ? {
            spawn: async (spec, onMessage, onExit, onStdout, onStderr) => {
              const handle = await deps.spawnThread!(spec, onMessage, onExit, onStdout, onStderr);
              this.spawnedThreads.add(handle);
              return {
                post: (v) => handle.post(v),
                terminate: () => {
                  this.spawnedThreads.delete(handle);
                  handle.terminate();
                },
              };
            },
          }
        : undefined,
    });
  }

  run(opts: NodeProcessRunOptions): void {
    const { deps } = this;

    // SAB only when the page is cross-origin isolated; otherwise the worker
    // falls back to sync XHR for its synchronous syscalls.
    const sab =
      (deps.sabBytes ?? 0) > 0 && typeof SharedArrayBuffer !== "undefined"
        ? createSyncBuffer(deps.sabBytes)
        : undefined;

    this.deps.syncServer.attach(
      deps.pid,
      async (payload) => {
        const { op, args } = decodeOpCall(payload);
        try {
          // A sync op in flight is proof of liveness: the worker is parked on
          // Atomics.wait/XHR and cannot post heartbeats. Without this the
          // watchdog kills a healthy worker mid-syscall — e.g. a script whose
          // spawnSync chains a dozen child workers back to back (each ~1.5s of
          // main-thread bundling) hits MAX_MISSED_HEARTBEATS before finishing.
          this.missedHeartbeats = 0;
          return encodeOpResult(true, await this.dispatch(op, args));
        } catch (err) {
          return encodeOpResult(false, marshalError(err));
        }
      },
      {
        sab,
        // A sync request is proof of liveness: the worker is parked on
        // Atomics.wait/XHR and cannot post its 5s heartbeat meanwhile.
        onActivity: () => {
          this.missedHeartbeats = 0;
        },
      },
    );

    const worker = new Worker(new URL("./node-process-worker.js", import.meta.url), {
      type: "module",
    });
    this.worker = worker;
    const rpc = createRpcPeer((m) => worker.postMessage(m));
    this.rpc = rpc;
    rpc.serveAny = (op, args) => this.dispatch(op, args);

    worker.onerror = (e) => {
      logger.error("process worker error", { pid: deps.pid, message: e.message });
      e.preventDefault();
      this.finish(1);
    };
    worker.onmessage = ({ data }: MessageEvent) => {
      if (this.deps.syncServer.handleWorkerMessage(deps.pid, data)) {
        // A sync request proves the worker is alive: it is parked on
        // Atomics.wait/XHR and cannot post its 5s heartbeat meanwhile. Reset
        // the watchdog counter here, or a long syscall (e.g. spawnSync
        // chaining a dozen child workers back to back) kills a healthy worker.
        this.missedHeartbeats = 0;
        return;
      }
      if (rpc.handle(data)) return;
      const msg = data as ProcWorkerMessage;
      switch (msg.type) {
        case "STDOUT":
          return this.onStdout?.(msg.data);
        case "STDERR":
          return this.onStderr?.(msg.data);
        case "PORT_EVENT":
          if (msg.event === "port-open") {
            this.openPorts.set(msg.data.port, msg.data.url);
          } else if (msg.event === "port-close") {
            this.openPorts.delete(msg.data.port);
          }
          return this.onPortEvent?.(msg.event, msg.data);
        case "THREAD_MSG":
          return this.onThreadMessage?.(msg.data);
        case "TTY_MODE":
          return this.onRawMode?.(msg.raw);
        case "STDIN_ACK": {
          const ack = this.stdinAcks.get(msg.seq);
          if (ack) {
            this.stdinAcks.delete(msg.seq);
            ack();
          }
          return;
        }
        case "HEARTBEAT":
          this.missedHeartbeats = 0;
          return;
        case "EXIT":
          return this.finish(msg.code);
      }
    };

    const run: ProcRunMessage = {
      type: "PROC_RUN",
      pid: deps.pid,
      code: opts.code,
      filename: opts.filename,
      args: opts.args ?? [],
      env: opts.env,
      cwd: opts.cwd,
      xhrUrl: deps.xhrUrl,
      hasSandbox: deps.sandbox !== undefined,
      hasShellService: deps.shellService !== undefined,
      hasWasmRegistry: deps.wasmRegistry !== undefined,
      sab,
      quiescenceCapMs: deps.quiescenceCapMs,
      sourceMap: opts.sourceMap,
      thread: opts.thread,
      terminal: opts.terminal,
      numericPid: opts.numericPid,
    };
    worker.postMessage(run);
    this.startWatchdog();
  }

  /** Deliver a value to the process's `parentPort`/IPC (`worker.postMessage`
   * in worker_threads terms). */
  postToThread(value: unknown): void {
    this.worker?.postMessage({ type: "THREAD_MSG", data: value });
  }

  /**
   * Write to the process's stdin (its `process.stdin` 'data' events).
   * Resolves once the worker acknowledges the chunk — the guest has pushed it
   * into `process.stdin` — so callers get backpressure for free. Resolves
   * immediately when no worker is running (the chunk is dropped, same as
   * before) or the process already exited.
   */
  writeInput(data: string | Uint8Array): Promise<void> {
    const worker = this.worker;
    if (!worker || this.exited) return Promise.resolve();
    const seq = ++this.stdinSeq;
    return new Promise<void>((resolve) => {
      this.stdinAcks.set(seq, resolve);
      worker.postMessage({ type: "STDIN", data, seq });
    });
  }

  /** Close the process's stdin (its `process.stdin` 'end' event). */
  endInput(): void {
    this.worker?.postMessage({ type: "STDIN_END" });
  }

  /** Update the attached terminal's winsize; the guest emits 'resize' and SIGWINCH. */
  resize(cols: number, rows: number): void {
    this.worker?.postMessage({ type: "RESIZE", cols, rows });
  }

  /**
   * Deliver a POSIX signal to the process (`process.kill(pid, sig)`
   * semantics): the guest emits the signal event and runs Node's default
   * action (exit 128 + signo) when nothing listens. SIGKILL/SIGSTOP cannot
   * be caught — they map to `kill()`.
   */
  signal(sig: string): void {
    if (sig === "SIGKILL" || sig === "SIGSTOP") {
      this.kill();
      return;
    }
    this.worker?.postMessage({ type: "SIGNAL", signal: sig });
  }

  /**
   * Terminate the worker — SIGKILL semantics. Resolves exit as 137 with
   * `signalCode` "SIGKILL" (128 + 9), matching the convention the exec
   * timeout already uses; a real reclaim, including synchronous infinite
   * loops.
   */
  kill(): void {
    this.killed = true;
    this.signalCode = "SIGKILL";
    this.finish(137);
  }

  private startWatchdog(): void {
    const check = () => {
      if (this.exited) return;
      this.missedHeartbeats++;
      if (this.missedHeartbeats > MAX_MISSED_HEARTBEATS) {
        logger.error("process worker missed heartbeats; terminating", { pid: this.deps.pid });
        this.finish(1);
        return;
      }
      this.heartbeatTimer = setTimeout(check, WATCHDOG_MS);
    };
    this.heartbeatTimer = setTimeout(check, WATCHDOG_MS);
  }

  private finish(code: number): void {
    if (this.exited) return;
    this.exited = true;
    for (const handle of this.spawnedThreads) {
      try {
        handle.terminate();
      } catch {
        /* a dead thread must not block teardown */
      }
    }
    this.spawnedThreads.clear();
    // The worker is gone — release any stdin writes still awaiting an ack.
    for (const ack of this.stdinAcks.values()) ack();
    this.stdinAcks.clear();
    if (this.heartbeatTimer) clearTimeout(this.heartbeatTimer);
    this.worker?.terminate();
    this.worker = null;
    this.rpc?.reset(new Error(this.killed ? "process killed" : `process exited with code ${code}`));
    this.deps.syncServer.detach(this.deps.pid);
    // The worker is gone — any port it left open is closed for good, but the
    // worker can't post that itself. Emit the closes so `port` listeners and
    // previews stop treating the server as live.
    for (const [port, url] of this.openPorts) {
      try {
        this.onPortEvent?.("port-close", { port, url });
      } catch {
        /* a listener error must not block teardown */
      }
    }
    this.openPorts.clear();
    this.resolveExit(code);
  }
}
