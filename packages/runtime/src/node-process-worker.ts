import { configureBrowserLogging, getLogger } from "@bolojs/log/browser";
import type { VfsBus } from "@bolojs/fs";
import type { SWSandbox } from "@bolojs/sandbox";
import {
  BOLO_NODE_VERSION,
  createLiveShimRegistry,
  createParentPortBridge,
  deliverProcessSignal,
  ProcessExit,
} from "@bolojs/node-runtime-shims";
import type { ProcessShim, SpawnedProcess } from "@bolojs/node-runtime-shims";
import { createRpcPeer } from "./rpc.js";
import { createRemoteDeps } from "./remote-objects.js";
import { registerCuratedWasmTools } from "@bolojs/registry/curated-tools";
import {
  createWasmNativeAddonLoader,
  warmWasmAddons,
  wasmAddonSpecifiers,
  bundleHasNativeAddon,
} from "@bolojs/registry/native-addon-resolver";
import { createSyncCaller } from "./sync-channel.js";
import { SourceMapIndex } from "./source-map.js";
import type { RawBundleSourceMap } from "@bolojs/registry/bundle";
import { setOkExpressionCallSiteReader } from "@bolojs/node-web-shims/dist/util/ok-expression.js";
import { createNodeTimers } from "./node-timers.js";
import { createEventLoop } from "./event-loop.js";
import {
  AsyncLocalStorage,
  emitInit,
  reserveAsyncId,
  runInAsyncScope,
  instrumentPromises,
} from "@bolojs/node-web-shims/dist/async_hooks.js";
import { trackEventTargetListeners } from "@bolojs/node-web-shims/dist/events.js";
import { installStructuredCloneFallback, snapshotEnv, wrapEnv } from "./env-snapshot.js";

// process.env is a coercion Proxy (process-shim); make structuredClone tolerate it.
installStructuredCloneFallback();

/**
 * node-semantics bridge for DOM Workers inside process realms.
 *
 * bolo emulates Node, so `process.versions.node` is present and isomorphic
 * native-addon runtimes (emnapi/wasi-threads — the chain inside rolldown,
 * `@rspack/browser`, svelte's compiler consumers) correctly detect Node and
 * take their Node code paths. Those paths use `worker_threads` semantics on
 * whatever `Worker` constructor the realm exposes — but inside the browser
 * the spawned objects are DOM Workers, whose event model differs in one
 * silent-fatal way: node `.on("message", fn)` delivers the *raw* posted
 * value, while DOM `addEventListener("message", fn)` delivers a MessageEvent
 * wrapping it in `.data`. emnapi normalizes this exact difference
 * (`ENVIRONMENT_IS_NODE ? e : e.data`), so a shim that forwards the event
 * object wedges the spawn handshake invisibly — no throw, just never
 * resolving promises (measured 2026-12-03 as the rspack compile wedge).
 * `.off`, `.ref`/`.unref` complete the surface emnapi touches; ref/unref
 * are no-ops because browser workers have no process-liveness concept.
 */
export const installNodeWorkerSemantics = (): void => {
  if (typeof globalThis.Worker !== "function") return;
  const proto = globalThis.Worker.prototype as unknown as Record<string, unknown>;
  if (typeof proto.once === "function") return;
  const wrapped = new WeakMap<object, Map<unknown, unknown>>();
  const wrap = (fn: (data: unknown) => void) =>
    function (this: object, event: MessageEvent) {
      fn.call(this, event.data);
    };
  const track = (worker: object, fn: unknown, w: unknown) => {
    if (!wrapped.has(worker)) wrapped.set(worker, new Map());
    wrapped.get(worker)!.set(fn, w);
  };
  proto.on = function (this: object, event: string, fn: (data: unknown) => void) {
    const w = wrap(fn);
    track(this, fn, w);
    (this as unknown as Worker).addEventListener(event, w as EventListener);
    return this;
  };
  proto.once = function (this: object, event: string, fn: (data: unknown) => void) {
    const target = this as unknown as Worker;
    const w = function (this: object, e: MessageEvent) {
      target.removeEventListener(event, w as EventListener);
      fn.call(this, e.data);
    };
    target.addEventListener(event, w as EventListener);
    return this;
  };
  proto.off = function (this: object, event: string, fn: unknown) {
    const w = wrapped.get(this)?.get(fn);
    if (w) (this as unknown as Worker).removeEventListener(event, w as EventListener);
    return this;
  };
  if (typeof proto.unref !== "function")
    proto.unref = function () {
      return this;
    };
  if (typeof proto.ref !== "function")
    proto.ref = function () {
      return this;
    };
};

installNodeWorkerSemantics();

// ponytail: see worker-script.ts — fire-and-forget to stay TLA-free.
configureBrowserLogging().catch(() => {});
const logger = getLogger(["bolo", "runtime", "node-process-worker"]);

/**
 * Process worker: one dedicated Worker per spawned node process. Receives the
 * bundled entry (built on the main thread by `bundleEntry`), materializes a
 * live shim registry bound to remote deps (VfsBus/SWSandbox over RPC + the
 * sync channel), then imports the bundle as a blob module in this realm.
 *
 * Termination semantics live here, not on the main thread: `process.exit`
 * throws ProcessExit → EXIT with its code; an uncaught error or unhandled
 * rejection → Node-formatted stderr + exit 1 unless the process registered
 * handlers; natural completion fires `beforeExit`/`exit` once the tracked
 * timers drain (bounded by a quiescence cap, or skipped while a server is
 * listening — the handle table in step 4 replaces this heuristic).
 * `kill()` on the main side simply terminates the Worker, which reclaims
 * even a synchronous infinite loop.
 */

export interface ProcRunMessage {
  type: "PROC_RUN";
  pid: string;
  code: string;
  filename: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  xhrUrl: string;
  hasSandbox: boolean;
  hasShellService: boolean;
  hasWasmRegistry: boolean;
  sab?: SharedArrayBuffer;
  quiescenceCapMs?: number;
  /**
   * The bundle's hidden source map (see `bundleEntry`). A bundle runs from a
   * single `blob:` URL, so stack frames point at the bundle — the map (with
   * `sourcesContent`) lets the worker resolve an `assert.ok(...)` call site
   * back to the original module (Node's falsy-expression message).
   */
  sourceMap?: RawBundleSourceMap;
  /** Present when this process runs a worker_threads thread. */
  thread?: { workerData?: unknown; threadId?: number };
  /**
   * Attach a terminal (pty) to the process's stdio: stdin/stdout/stderr
   * report isTTY with these dimensions, resize events flow back through
   * RESIZE, and setRawMode reports through TTY_MODE.
   */
  terminal?: { cols: number; rows: number };
  /** Numeric pid exposed as `process.pid` inside the guest (container Process.pid). */
  numericPid?: number;
}

/** Host → worker control messages (posted by NodeProcess). */
export type ProcHostMessage =
  | { type: "STDIN"; data: string | Uint8Array; seq?: number }
  | { type: "STDIN_END" }
  | { type: "RESIZE"; cols: number; rows: number }
  | { type: "SIGNAL"; signal: string };

export const isProcHostMessage = (msg: unknown): msg is ProcHostMessage => {
  const type = (msg as { type?: string } | null)?.type;
  return type === "STDIN" || type === "STDIN_END" || type === "RESIZE" || type === "SIGNAL";
};

export type ProcWorkerMessage =
  | { type: "STDOUT"; data: string }
  | { type: "STDERR"; data: string }
  | { type: "EXIT"; code: number }
  | { type: "PORT_EVENT"; event: string; data: { port: number; url?: string } }
  | { type: "THREAD_MSG"; data: unknown }
  | { type: "TTY_MODE"; raw: boolean }
  | { type: "STDIN_ACK"; seq: number }
  | { type: "HEARTBEAT" };

declare global {
  // eslint-disable-next-line no-var
  var __browserContainers:
    | {
        vfs: VfsBus;
        sandbox?: SWSandbox;
        shims: Record<string, unknown>;
        timers?: {
          setTimeout: (fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => unknown;
          clearTimeout: (t: unknown) => unknown;
          setInterval: (fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => unknown;
          clearInterval: (t: unknown) => unknown;
          setImmediate?: (fn: (...a: unknown[]) => void, ...rest: unknown[]) => unknown;
          clearImmediate?: (t: unknown) => unknown;
        };
        /** tty_wrap binding published when the process has a terminal — see
         * node-web-shims/src/tty.ts. */
        ttyWrap?: {
          isTTY?: (fd: number) => boolean;
          windowSize?: (fd: number) => [number, number];
          setRawMode?: (fd: number, raw: boolean) => unknown;
          TTY?: new (fd: number, ctx?: { code?: number }) => unknown;
        };
      }
    | undefined;
}

const post = (msg: ProcWorkerMessage | unknown) => (self as unknown as Worker).postMessage(msg);

const formatUncaught = (err: unknown, version: string): string => {
  const body = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
  return `Uncaught ${body}\n\nNode.js ${version}\n`;
};

setInterval(() => {
  post({ type: "HEARTBEAT" });
}, 5000);

let processShim: ProcessShim | null = null;
let exited = false;
// Host control messages (STDIN/STDIN_END/RESIZE/SIGNAL) that arrive after
// PROC_RUN but before runProcess installs its listener are queued here and
// flushed once the process shim exists — postMessage ordering guarantees
// they would otherwise be dropped.
const pendingHostMessages: ProcHostMessage[] = [];
let hostListenerReady = false;
/** Fatal uncaught error: Node prints it, runs 'exit' handlers with code 1, then exits 1. */
const crash = (err: unknown) => {
  post({
    type: "STDERR",
    data: formatUncaught(err, processShim?.version ?? BOLO_NODE_VERSION),
  });
  if (processShim) {
    processShim.exitCode = 1;
    try {
      processShim.emit("exit", 1);
    } catch {
      /* exit handlers must not mask the crash */
    }
  }
  // Exit handlers may overwrite process.exitCode (Node honours it).
  finish(processShim?.exitCode ?? 1);
};
const finish = (code: number) => {
  if (exited) return;
  exited = true;
  post({ type: "EXIT", code });
};

// Uncaught errors inside the worker realm: hand to the process's
// 'uncaughtException' listeners when present, else Node-formatted exit 1.
const handleUncaught = (err: unknown): boolean => {
  if (exited) return true;
  if (err instanceof ProcessExit) {
    finish(err.code);
    return true;
  }
  // Node routes fatal errors through the active domain first
  // (uncaughtExceptionCaptureCallback → process.domain._errorHandler); a
  // domain 'error' handler that returns true swallows the exception before
  // 'uncaughtException' listeners or the default crash path run.
  const domain = (
    processShim as unknown as {
      domain?: { _errorHandler?: (e: unknown) => boolean } | null;
    } | null
  )?.domain;
  if (domain && typeof domain._errorHandler === "function") {
    try {
      if (domain._errorHandler(err)) return true;
    } catch (er2) {
      err = er2;
    }
  }
  if (
    processShim &&
    (processShim.listenerCount("uncaughtException") > 0 ||
      processShim.hasUncaughtExceptionCaptureCallback())
  ) {
    processShim.emit("uncaughtException", err, "uncaughtException");
    return true;
  }
  crash(err);
  return true;
};
self.addEventListener("error", (ev: ErrorEvent) => {
  if (exited) return;
  handleUncaught(ev.error ?? ev.message);
  ev.preventDefault();
});

self.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => {
  if (exited) return;
  const reason = ev.reason;
  if (reason instanceof ProcessExit) {
    finish(reason.code);
    return;
  }
  // createLiveShimRegistry installs its own unhandledrejection hook that
  // emits on the process shim; only crash when nobody is listening.
  if (processShim && processShim.listenerCount("unhandledRejection") > 0) return;
  crash(reason);
});

const runProcess = async (msg: ProcRunMessage) => {
  // Live winsize for the tty_wrap binding — RESIZE messages update these.
  let ttyCols = msg.terminal?.cols ?? 80;
  let ttyRows = msg.terminal?.rows ?? 24;
  // process.stdin.setRawMode / tty.WriteStream.setRawMode report through
  // here to the host (NodeProcess.onRawMode → SpawnOptions.terminal
  // .onRawMode), which flips its line discipline to match.
  const reportRawMode = (raw: boolean) => post({ type: "TTY_MODE", raw });
  // The bundle's hidden source map resolves a stack frame that points at the
  // single `blob:` URL back to the original module — `assert.ok(expr)` then
  // reports the falsy expression the way Node does (reading the caller's
  // source file). Installed per-run: the map (and bundle) is process-scoped.
  if (msg.sourceMap) {
    try {
      const index = new SourceMapIndex(msg.sourceMap);
      setOkExpressionCallSiteReader((callSite) => {
        const mapped = index.originalPositionFor(callSite.line + 1, callSite.column);
        if (!mapped?.content) return undefined;
        return { source: mapped.content, line: mapped.line, column: mapped.column };
      });
    } catch (err) {
      logger.warn("ok-expression source map install failed", { error: String(err) });
    }
  } else {
    setOkExpressionCallSiteReader(undefined);
  }
  const rpc = createRpcPeer((m) => post(m));
  // Promise continuations announce an async resource so async_hooks
  // init/before/after/promiseResolve fire around them (Node parity).
  instrumentPromises();
  // Track EventTarget listeners so events.getEventListeners() can report
  // them (unenv's implementation reads a private symbol that does not exist).
  trackEventTargetListeners();

  // Live worker threads keep the process alive (Node refs a Worker until it
  // exits) — the drain loop waits for them, so the thread's 'exit' event
  // still reaches the parent before the process goes away.
  const liveThreads = new Set<Promise<void>>();

  // worker_threads: a thread is a spawned process worker. `spawnProcess`
  // asks the main thread for one over rpc (`thread.*` ops — main bundles the
  // file, spawns the NodeProcess, and relays messages both ways). Message
  // values cross as rpc args: structured-clone fidelity minus transferables.
  const spawnProcess = (spec: {
    filename?: string;
    code?: string;
    args?: readonly string[];
    env?: Record<string, string>;
    cwd?: string;
    workerData?: unknown;
    threadId?: number;
  }): SpawnedProcess | undefined => {
    let onMessage: ((v: unknown) => void) | null = null;
    let onExit: ((c: number) => void) | null = null;
    let onError: ((e: unknown) => void) | null = null;
    let onStdout: ((d: string) => void) | null = null;
    let onStderr: ((d: string) => void) | null = null;
    let resolveLifetime: (() => void) | undefined;
    const lifetime = new Promise<void>((resolve) => {
      resolveLifetime = resolve;
    });
    // A worker_threads thread carries a threadId; a child_process spawn does
    // not. Both are ref'd handles in Node: the process stays alive until the
    // child exits (so its 'exit' event still reaches the parent — the Node
    // test suite leans on this when a test's last mustCall fires from a
    // spawned child's completion).
    liveThreads.add(lifetime);
    const wrapExit = (c: number) => {
      liveThreads.delete(lifetime);
      resolveLifetime?.();
      onExit?.(c);
    };
    // Node semantics: no explicit options.env → the child inherits the
    // parent's env. The env proxy is not structured-cloneable, so post a
    // plain snapshot through rpc.
    const specWithEnv = { ...spec, env: spec.env ?? snapshotEnv(processShim?.env) };
    const idP = rpc
      .call<number>(
        "thread.spawn",
        specWithEnv,
        (v: unknown) => onMessage?.(v),
        (c: number) => wrapExit(c),
        (d: string) => onStdout?.(d),
        (d: string) => onStderr?.(d),
      )
      .catch((err) => {
        liveThreads.delete(lifetime);
        resolveLifetime?.();
        onError?.(err);
        return -1;
      });
    return {
      postMessage: (v) => {
        void idP.then((id) => id >= 0 && rpc.call("thread.send", id, v));
      },
      terminate: () => {
        void idP.then((id) => id >= 0 && rpc.call("thread.terminate", id));
      },
      setOnStdout: (cb) => {
        onStdout = cb;
      },
      setOnStderr: (cb) => {
        onStderr = cb;
      },
      setOnMessage: (cb) => {
        onMessage = cb;
      },
      setOnExit: (cb) => {
        onExit = cb;
      },
      setOnError: (cb) => {
        onError = cb;
      },
    };
  };

  const thread = msg.thread
    ? createParentPortBridge((v) => post({ type: "THREAD_MSG", data: v }))
    : undefined;
  const caller = createSyncCaller({
    pid: msg.pid,
    xhrUrl: msg.xhrUrl,
    sab: msg.sab,
    postMessage: (m, _transfer) => post(m),
    // Default ceiling: a sync call can legitimately run for minutes
    // (spawnSync of a node script re-bundles the child on the main thread).
    // The old hard-coded 30s killed long spawnSync chains mid-run with no
    // stderr, indistinguishable from a hang.
  });
  void caller;

  const remote = createRemoteDeps({
    rpc,
    syncCaller: caller,
    hasSandbox: msg.hasSandbox,
    hasWasmRegistry: msg.hasWasmRegistry,
    hasShellService: msg.hasShellService,
  });

  // Process workers are separate realms: the main thread's registerWasmTool
  // registry and warmed addon map do NOT cross postMessage. Re-register the
  // curated tool set and build this realm's own .node → WASM-variant loader.
  // (child_process dispatch still rides the remote wasmRegistry proxy to the
  // main thread; the local registry covers realm-local lookups.)
  if (msg.hasWasmRegistry) {
    registerCuratedWasmTools({ vfs: remote.vfs });
  }
  const wasmAddons: Record<string, unknown> = {};
  const nativeAddonLoader = createWasmNativeAddonLoader({
    vfs: remote.vfs,
    addons: wasmAddons,
  });

  const shims = createLiveShimRegistry({
    vfs: remote.vfs,
    sandbox: remote.sandbox,
    wasmRegistry: remote.wasmRegistry as never,
    shellService: remote.shellService as never,
    cwd: msg.cwd,
    argv: ["node", msg.filename, ...msg.args],
    onStdout: (data) => post({ type: "STDOUT", data }),
    onStderr: (data) => post({ type: "STDERR", data }),
    onPortEvent: (event, data) => post({ type: "PORT_EVENT", event, data }),
    spawnProcess,
    // `child_process.*Sync`: the worker blocks on the sync channel while the
    // main thread runs the child to completion and ships stdio back.
    spawnSyncProcess: remote.spawnSync,
    tty: msg.terminal
      ? { cols: msg.terminal.cols, rows: msg.terminal.rows, onRawMode: reportRawMode }
      : undefined,
    workerThread: thread
      ? {
          workerData: msg.thread!.workerData,
          parentPort: thread.port,
          threadId: msg.thread!.threadId,
        }
      : undefined,
    nativeAddonLoader,
  });
  processShim = shims.process as ProcessShim;
  const nextTick = processShim.nextTick;
  // Ticks queued inside an event-loop callback go through the deferred queue:
  // the loop drains them after each non-throwing callback, and Node holds the
  // queue across a throwing one (test-timers-immediate-queue-throw). `loop`
  // is assigned before any bundled code can call nextTick.
  const deferredTick = (
    processShim as unknown as {
      _nextTickDeferred?: (fn: (...a: unknown[]) => void, ...args: unknown[]) => void;
    }
  )._nextTickDeferred;
  let loop: ReturnType<typeof createEventLoop> | undefined;
  processShim.nextTick = ((fn: unknown, ...args: unknown[]) => {
    if (typeof fn !== "function") return nextTick(fn as never, ...args);
    // Capture the async context (AsyncLocalStorage store) and announce the
    // async resource, so async_hooks sees 'init'/'before'/'after' around the
    // callback like Node does.
    const run = AsyncLocalStorage.snapshot();
    // Node does not report nextTick through 'init', only through
    // before/after — so reserve an id instead of announcing a resource.
    const asyncId = reserveAsyncId();
    const wrapped = (...cbArgs: unknown[]) =>
      runInAsyncScope(asyncId, () => Reflect.apply(fn, undefined, cbArgs)) as unknown;
    if (loop?.inCallback() && deferredTick) {
      return deferredTick(wrapped, ...args);
    }
    return nextTick(wrapped, ...args);
  }) as ProcessShim["nextTick"];
  // PROC_RUN carries the spawn-time env as a plain cloneable record; Node
  // semantics are that options.env *replaces* the environment, so a provided
  // env is installed wholesale (the coercion proxy is rebuilt over it).
  // Wrap the coercion proxy so empty-name assignments are dropped (POSIX
  // semantics, test-process-env).
  processShim.env = wrapEnv(processShim.env ?? {});
  if (msg.env) {
    processShim.env = wrapEnv(snapshotEnv(msg.env));
  }
  // A pty-attached process gets terminal defaults — user-supplied env wins.
  if (msg.terminal) {
    processShim.env.TERM ??= "xterm-256color";
    processShim.env.COLUMNS ??= String(msg.terminal.cols);
    processShim.env.LINES ??= String(msg.terminal.rows);
  }
  if (msg.numericPid !== undefined) {
    processShim.pid = msg.numericPid;
  }
  // REPL fidelity: eval/new Function inside the guest can only see `process`
  // when it is a realm global — bundled modules get it as a binding, but
  // dynamically evaluated code resolves through globalThis.
  (globalThis as { process?: unknown }).process = processShim;
  // child_process.fork IPC: `process.send`/`process.on('message')` ride the
  // same THREAD_MSG transport as parentPort, wrapped in IPC envelopes.
  const ipcProcess = processShim as ProcessShim & {
    send?: (m: unknown) => boolean;
    disconnect?: () => void;
  };
  ipcProcess.send = (m: unknown) => {
    post({ type: "THREAD_MSG", data: { type: "IPC_MESSAGE", data: m } });
    return true;
  };
  ipcProcess.disconnect = () => {
    post({ type: "THREAD_MSG", data: { type: "IPC_DISCONNECT" } });
    processShim.emit("disconnect");
  };
  // process.exit must be uncatchable (Node semantics): run the shim's exit
  // handlers, tell the host, then stall until the host terminates this worker.
  const shimExit = processShim.exit;
  processShim.exit = ((code?: number) => {
    try {
      shimExit(code);
    } catch (err) {
      if (!(err instanceof ProcessExit)) throw err;
      finish(err.code);
      for (;;) {
        /* host terminates the worker on EXIT */
      }
    }
    // shimExit returned without throwing: the script overrode
    // process.reallyExit with a non-terminating function — Node lets the
    // script run on to natural completion (test-process-really-exit).
  }) as typeof processShim.exit;
  globalThis.__browserContainers = {
    vfs: remote.vfs,
    sandbox: remote.sandbox,
    shims,
    // tty_wrap binding for node:tty (tty.isatty, WriteStream/ReadStream
    // setRawMode + windowSize) — only published for pty-attached processes.
    ttyWrap: msg.terminal
      ? {
          isTTY: (fd: number) => fd === 0 || fd === 1 || fd === 2,
          windowSize: () => [ttyCols, ttyRows] as [number, number],
          setRawMode: (_fd: number, raw: boolean) => reportRawMode(raw),
        }
      : undefined,
  };

  // Host → worker control channel: stdin bytes/EOF, winsize, signals.
  // Anything that arrived before this listener existed was queued by the
  // PROC_RUN dispatcher and is flushed now, in order.
  const handleHostMessage = (host: ProcHostMessage) => {
    const stdin = processShim?.stdin;
    switch (host.type) {
      case "STDIN":
        stdin?._push(host.data);
        // Backpressure: the host's Process.input WritableStream awaits this
        // ack before accepting the next chunk, so a fast producer can't
        // outrun the guest's stdin queue.
        if (host.seq !== undefined) post({ type: "STDIN_ACK", seq: host.seq });
        return;
      case "STDIN_END":
        stdin?._end();
        return;
      case "RESIZE":
        // Winsize/SIGWINCH only exist for a pty-attached process.
        if (!msg.terminal) return;
        ttyCols = host.cols;
        ttyRows = host.rows;
        processShim?._ttyResize(host.cols, host.rows);
        processShim?.emit("SIGWINCH");
        return;
      case "SIGNAL":
        if (processShim) deliverProcessSignal(processShim, host.signal);
        return;
    }
  };
  self.addEventListener("message", (ev: MessageEvent) => {
    const data = ev.data as ProcHostMessage | null;
    if (isProcHostMessage(data)) handleHostMessage(data);
  });
  hostListenerReady = true;
  for (const queued of pendingHostMessages.splice(0)) handleHostMessage(queued);

  // Route worker-realm rpc-* and thread/IPC messages arriving while running.
  self.addEventListener("message", (ev: MessageEvent) => {
    if (rpc.handle(ev.data)) return;
    const msg = ev.data as { type?: string; data?: unknown } | null;
    if (msg?.type === "THREAD_MSG") {
      const data = msg.data as { type?: string; data?: unknown } | null;
      if (data?.type === "IPC_MESSAGE") processShim?.emit("message", data.data);
      else if (data?.type === "IPC_DISCONNECT") processShim?.emit("disconnect");
      else thread?.deliver(data);
    }
  });

  // Node-style event loop owned by the worker (event-loop.ts) schedules and owns
  // ordering/liveness; node-timers.ts layers the public Timeout/Immediate API on
  // top, backed by loop handles. Injected into the bundle's globals via
  // `__browserContainers.timers` (GLOBALS_BANNER) and the `node:timers` shim;
  // infrastructure timers (logtape, rpc) use the realm's real globals and never
  // count as handles.
  loop = createEventLoop({
    drainTicks: () => processShim?.drainTicks(),
    onUncaught: handleUncaught,
    isExited: () => exited,
  });
  const { timers: trackedTimers, promises: timerPromises } = createNodeTimers({
    setTimer: (fn, ms) => loop.setTimeout(fn, ms),
    clearTimer: (h) => loop.clearTimeout(h),
    setImmediate: (fn) => loop.setImmediate(fn),
    clearImmediate: (h) => loop.clearImmediate(h),
    warn: (name, message) => {
      const warning = Object.assign(new Error(message), { name });
      processShim?.emit("warning", warning);
    },
  });
  globalThis.__browserContainers!.timers = trackedTimers;
  // happy-dom (AsyncTaskManager TIMER), zx and other DOM-adjacent packages
  // capture Node's immediate API off the realm — `globalThis.setImmediate.bind
  // (globalThis)` — at module scope, which throws "Cannot read properties of
  // undefined (reading 'bind')" in a browser realm where the pair doesn't
  // exist. Publish the loop-backed pair so those captures get Node semantics
  // (ref-counted, drained before exit) instead of crashing.
  globalThis.setImmediate = trackedTimers.setImmediate as unknown as typeof setImmediate;
  globalThis.clearImmediate = trackedTimers.clearImmediate as unknown as typeof clearImmediate;
  // `require('node:timers')` sees the same implementation.
  const timersShim = shims.timers as Record<string, unknown> | undefined;
  shims.timers = { ...timersShim, ...trackedTimers, promises: timerPromises };
  shims["timers/promises"] = timerPromises;

  const hasRefedTimers = () => loop.hasRefed();
  // process.stdin is a ref'd handle while the guest reads it (flowing 'data',
  // a 'readable' listener, resume(), or an explicit ref()): a process whose
  // only pending work is "wait for stdin data" must not drain to exit — the
  // same reason an active stdin keeps a real Node process alive.
  const stdin = processShim?.stdin as unknown as { _hasRef?: () => boolean } | undefined;
  const stdinKeepsAlive = () => stdin?._hasRef?.() === true;
  const origSet = globalThis.setTimeout.bind(globalThis);

  // Node's event loop is already active while the entry module is being
  // evaluated. Start the pump before importing the bundle: otherwise a
  // top-level await on a timer/immediate can never resolve because the loop
  // only began after module evaluation completed. The pump does not decide
  // liveness; the drain logic below still uses refed handles, live threads,
  // and registered servers before emitting beforeExit/exit.
  void loop.runContinuously();

  const sleep = (ms: number) => new Promise<void>((r) => origSet(r, ms));
  // A registered fetch handler means a server is listening — a live handle
  // that keeps the process alive past top-level completion.
  const serving = () => remote.fetchHandlerCount() > 0;

  let explicitExit: number | undefined;
  let fatal: unknown;
  try {
    // `.node` requires inside the bundle resolve through nativeAddonLoader,
    // which is synchronous — the variant packages must be warm before the
    // module executes. Quoted-specifier probe; a warm failure is not fatal
    // (the loader throws a catalogued error if a `.node` require actually
    // runs, and false-positive probes must not kill the process).
    if (bundleHasNativeAddon(msg.code)) {
      try {
        Object.assign(wasmAddons, await warmWasmAddons(wasmAddonSpecifiers()));
      } catch {
        // Variant CDN unreachable — defer to the loader's catalogued error.
      }
    }
    const blob = new Blob([msg.code], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const mod = (await import(/* @vite-ignore */ url)) as {
      default?: { fetch?: (req: Request) => Promise<Response> };
    };
    // Workers-style default export with .fetch → auto-register (same as the
    // main-thread path in ShellService.runNodeApp).
    const exportedApp = mod?.default;
    if (exportedApp && typeof exportedApp.fetch === "function" && remote.sandbox) {
      remote.sandbox.onFetch(exportedApp.fetch.bind(exportedApp));
      post({
        type: "PORT_EVENT",
        event: "server-ready",
        data: { port: 3000, url: "https://sandbox.local" },
      });
      post({
        type: "PORT_EVENT",
        event: "port-open",
        data: { port: 3000, url: "https://sandbox.local" },
      });
    }
  } catch (err) {
    if (err instanceof ProcessExit) {
      explicitExit = err.code;
    } else {
      fatal = err;
    }
  }

  if (fatal !== undefined) {
    if (processShim.listenerCount("uncaughtException") > 0) {
      processShim.emit("uncaughtException", fatal, "uncaughtException");
    } else {
      crash(fatal);
      return;
    }
  }

  if (explicitExit !== undefined) {
    finish(explicitExit);
    return;
  }

  // Event-loop liveness: keep running while refed handles exist. A serving
  // server or a live interval keeps the process alive indefinitely (matches
  // Node — kill() is the reclaim, not a quiescence cap). beforeExit may
  // itself schedule work, so it re-enters the drain loop.
  await loop.yieldTask();
  for (;;) {
    // The continuously running pump started before module evaluation already
    // drives timers and immediates. Poll liveness here instead of invoking
    // loop.run() a second time; concurrent pumps would reorder phases and a
    // bounded pump cannot represent a loop that must already exist during
    // top-level await.
    // Grace period: unhandledrejection events and just-posted messages are
    // delivered as tasks after the last timer; quiescence must not race them.
    await sleep(10);
    if (exited) return;
    if (hasRefedTimers() || stdinKeepsAlive()) continue;
    // A live worker thread or child process is a ref'd handle in Node — the
    // process stays alive until it exits (so its 'exit' event still fires).
    // Poll instead of awaiting the handle: the loop must keep running timers
    // meanwhile.
    if (liveThreads.size > 0) {
      await sleep(10);
      continue;
    }
    // A listening server keeps the process alive — the worker must not emit
    // exit while one is registered (main would terminate it and kill the
    // server). Poll rather than park: server.close() inside a handler must
    // still let the process reach beforeExit/exit.
    if (serving()) {
      await sleep(50);
      continue;
    }
    try {
      processShim.emit("beforeExit", processShim.exitCode ?? 0);
    } catch (err) {
      if (err instanceof ProcessExit) finish(err.code);
      else crash(err);
      return;
    }
    // Node drains the nextTick queue and promise jobs scheduled by beforeExit
    // handlers before deciding the loop is done — a setImmediate queued from
    // a nextTick still keeps the process alive, and beforeExit fires again on
    // the next drain. Yield a real task so microtasks and the browser's
    // unhandledrejection delivery run first.
    processShim.drainTicks();
    // Work scheduled by beforeExit (a pending listen, a ref'd timer) means
    // the loop runs another iteration — Node re-emits beforeExit after that
    // drain, which is what lets a listen→close cycle inside a beforeExit
    // handler still reach the next beforeExit (test-process-beforeexit).
    if (hasRefedTimers() || liveThreads.size > 0 || serving() || stdinKeepsAlive()) continue;
    await loop.yieldTask();
    processShim.drainTicks();
    if (exited) return;
    // beforeExit scheduled new work — drain again before exiting.
    if (hasRefedTimers() || liveThreads.size > 0 || serving() || stdinKeepsAlive()) continue;
    break;
  }

  if (exited) return;
  try {
    processShim.emit("exit", processShim.exitCode ?? 0);
  } catch (err) {
    finish(err instanceof ProcessExit ? err.code : 1);
    return;
  }
  finish(processShim.exitCode ?? 0);
};

self.onmessage = (ev: MessageEvent) => {
  const msg = ev.data as { type?: string };
  if (msg?.type === "PROC_RUN") {
    void runProcess(msg as ProcRunMessage).catch((err) => {
      logger.error("process worker failed", { error: String(err) });
      post({
        type: "STDERR",
        data: formatUncaught(err, processShim?.version ?? BOLO_NODE_VERSION),
      });
      finish(1);
    });
    return;
  }
  // Host control messages that beat runProcess's listener setup are queued
  // for the flush; once the listener is live they are handled directly.
  if (!hostListenerReady && isProcHostMessage(msg)) {
    pendingHostMessages.push(msg);
  }
};
