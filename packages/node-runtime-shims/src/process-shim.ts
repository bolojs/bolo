import { createEventsShim, createStringDecoderShim } from "@bolojs/node-web-shims";

const { EventEmitter } = createEventsShim();
const { StringDecoder } = createStringDecoderShim();

/**
 * Node version the runtime reports for compatibility (`process.version`,
 * `process.versions.node`, uncaught-error trailers). Keep in sync with
 * `apps/compat-harness/src/manifest.json` `nodeVersion`.
 */
export const BOLO_NODE_VERSION = "v22.12.0";

/**
 * Terminal (pty) attachment for the process's stdio. Present when the host
 * spawned the process with `SpawnOptions.terminal`: stdin/stdout/stderr
 * report `isTTY`, carry `columns`/`rows`, and `setRawMode` reports mode
 * changes back to the host through `onRawMode` so the host's line
 * discipline (e.g. a ptylib soft pty) can follow.
 */
export interface ProcessTtyOptions {
  readonly cols: number;
  readonly rows: number;
  readonly onRawMode?: (raw: boolean) => void;
}

export interface ProcessShimOptions {
  readonly cwd?: string;
  readonly argv?: string[];
  readonly env?: Record<string, string | undefined>;
  readonly onStdout?: (data: string) => void;
  readonly onStderr?: (data: string) => void;
  /** Attach a terminal to stdin/stdout/stderr (pty semantics). */
  readonly tty?: ProcessTtyOptions;
  /**
   * Resolves a `node:*` builtin name (with or without the `node:` prefix)
   * to its live shim — the backing for `process.getBuiltinModule`.
   */
  readonly getBuiltinModule?: (name: string) => unknown;
}

/**
 * Thrown by `process.exit()` to unwind the caller's stack, since the main
 * thread cannot be terminated. Embedders (ShellService.runNodeApp) catch it and
 * report `code` as the exit status. Scripts that swallow it with a bare
 * try/catch will keep running: a limit of the main-thread stopgap, resolved by
 * the worker-per-process model (v0.2.0).
 */
export class ProcessExit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`process.exit(${code})`);
    this.name = "ProcessExit";
    this.code = code;
  }
}

const toText = (chunk: unknown): string =>
  typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk as ArrayBufferView);

/**
 * Node coerces every env write through ToString — `process.env.N = 42` reads
 * back "42" (test-process-env). A Proxy over a plain backing map also keeps
 * `delete process.env.X`, `'X' in process.env` and Object.keys/spread
 * enumeration working with no extra traps.
 */
const createEnv = (initial: Record<string, string | undefined> = {}) => {
  const backing: Record<string, string> = {};
  for (const [key, value] of Object.entries(initial)) {
    if (value !== undefined) backing[key] = String(value);
  }
  return new Proxy(backing, {
    set: (target, key, value) => {
      target[key as string] = String(value);
      return true;
    },
  });
};

// There is no real host CPU to report; browsers mask architecture anyway.
// UA sniffing catches the arm64 case (Apple Silicon reports "arm" in some
// engines); everything else defaults to x64 like the wasm-era baseline.
const detectArch = (): string => {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const hint = `${nav?.userAgent ?? ""} ${nav?.platform ?? ""}`;
  return /arm|aarch64/i.test(hint) ? "arm64" : "x64";
};

const stripNodePrefix = (name: string): string =>
  name.startsWith("node:") ? name.slice("node:".length) : name;

interface EmitWarningOptions {
  type?: string;
  code?: string;
  ctor?: new (message: string) => Error;
  detail?: string;
}

// Mirrors Node's ERR_INVALID_ARG_TYPE phrasing ("Received type string ('x')").
const describeReceived = (value: unknown): string => {
  if (value == null) return ` Received ${value}`;
  if (typeof value === "function") return ` Received function ${value.name}`;
  if (typeof value === "object") {
    const name = (value as object).constructor?.name;
    return name ? ` Received an instance of ${name}` : " Received [Object: null prototype]";
  }
  let shown = String(typeof value === "symbol" ? value.toString() : value);
  if (typeof value === "string") shown = `'${value}'`;
  if (typeof value === "bigint") shown = `${value}n`;
  return ` Received type ${typeof value} (${shown})`;
};

// Node's value-only rendering for the exit-code messages: "true", "2n",
// "2.1", "an instance of Object" — the type is already spelled out in the
// surrounding sentence, so the value is printed bare.
const formatReceivedValue = (value: unknown): string => {
  if (value === null) return "null";
  if (typeof value === "object") {
    const name = (value as object).constructor?.name;
    return name ? `an instance of ${name}` : "an instance of Object";
  }
  if (typeof value === "bigint") return `${value}n`;
  return String(value);
};

// Named `process` on purpose: V8's "Cannot delete property" message uses the
// constructor name, and Node prints `#<process>`.
const ProcessShim = class process extends EventEmitter {};

interface StdioStream extends InstanceType<typeof EventEmitter> {
  write: (chunk: unknown, ...rest: unknown[]) => boolean;
  isTTY: boolean;
  columns?: number;
  rows?: number;
  setRawMode?: (flag: boolean) => unknown;
  /** Host-side winsize update: refresh columns/rows and emit 'resize'. */
  _setSize?: (cols: number, rows: number) => void;
}

const applyTty = (stream: StdioStream, tty: ProcessTtyOptions | undefined): void => {
  if (!tty) return;
  stream.isTTY = true;
  stream.columns = tty.cols;
  stream.rows = tty.rows;
  if (tty.onRawMode) {
    stream.setRawMode = (flag: boolean) => {
      tty.onRawMode!(flag);
      return stream;
    };
  }
  stream._setSize = (cols: number, rows: number) => {
    stream.columns = cols;
    stream.rows = rows;
    stream.emit("resize");
  };
};

const createStdioStream = (
  onWrite?: (data: string) => void,
  tty?: ProcessTtyOptions,
): StdioStream => {
  const stream = new EventEmitter() as unknown as StdioStream;
  stream.isTTY = false;
  stream.write = (chunk: unknown, ...rest: unknown[]) => {
    onWrite?.(toText(chunk));
    const callback = rest.find((arg) => typeof arg === "function") as (() => void) | undefined;
    callback?.();
    return true;
  };
  applyTty(stream, tty);
  return stream;
};

/**
 * `process.stdin` — a readable-side EventEmitter the host feeds through
 * `_push`/`_end` (the worker's STDIN/STDIN_END messages). Chunks queue while
 * paused and flush on resume or when the first 'data' listener attaches
 * (Node's flowing-mode switch). With a `tty` option the stream reports
 * isTTY/columns/rows and `setRawMode` forwards to the host.
 */
export interface StdinStream extends InstanceType<typeof EventEmitter> {
  isTTY: boolean;
  columns: number;
  rows: number;
  isPaused: () => boolean;
  pause: () => StdinStream;
  resume: () => StdinStream;
  ref: () => StdinStream;
  unref: () => StdinStream;
  setEncoding: (encoding: string) => StdinStream;
  setRawMode?: (flag: boolean) => StdinStream;
  _push: (chunk: string | Uint8Array) => void;
  _end: () => void;
  _setSize: (cols: number, rows: number) => void;
  /**
   * Whether the stream currently holds the event loop open, Node-style: an
   * explicit ref() wins, an explicit unref() loses, and otherwise the stream
   * is ref'd while it is reading (flowing 'data' mode or a 'readable'
   * listener) and not ended. The process worker's drain loop consults this —
   * a guest whose only pending work is "wait for stdin" must not exit.
   */
  _hasRef: () => boolean;
}

const createStdinStream = (tty?: ProcessTtyOptions): StdinStream => {
  const stream = new EventEmitter() as unknown as StdinStream;
  let decoder = new StringDecoder("utf8");
  const pending: string[] = [];
  let flowing = false;
  let ended = false;
  let readableListeners = 0;
  // Explicit ref()/unref() overrides the automatic read-state liveness, like
  // Node's handle.ref()/unref() on the underlying socket.
  let userRef: boolean | undefined;

  stream.isTTY = tty !== undefined;
  stream.columns = tty?.cols ?? 80;
  stream.rows = tty?.rows ?? 24;
  stream.isPaused = () => !flowing;
  stream.pause = () => {
    flowing = false;
    return stream;
  };
  stream.resume = () => {
    if (ended) return stream;
    flowing = true;
    while (pending.length > 0) stream.emit("data", pending.shift());
    return stream;
  };
  stream.ref = () => {
    userRef = true;
    return stream;
  };
  stream.unref = () => {
    userRef = false;
    return stream;
  };
  stream.setEncoding = (encoding: string) => {
    // StringDecoder normalizes aliases and throws ERR_UNKNOWN_ENCODING for
    // anything Node wouldn't accept — same validation as setEncoding.
    decoder = new StringDecoder(encoding);
    return stream;
  };
  stream._hasRef = () => !ended && (userRef ?? (flowing || readableListeners > 0));
  stream._push = (chunk: string | Uint8Array) => {
    if (ended) return;
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    if (flowing) stream.emit("data", text);
    else pending.push(text);
  };
  stream._end = () => {
    if (ended) return;
    ended = true;
    // Flush the decoder's trailing partial character before 'end' — Node
    // delivers it ahead of the 'end' event like any other chunk.
    const rest = decoder.end();
    if (rest) {
      if (flowing) stream.emit("data", rest);
      else pending.push(rest);
    }
    // Node delivers queued chunks before 'end' once the stream is flowing.
    if (flowing) while (pending.length > 0) stream.emit("data", pending.shift());
    stream.emit("end");
  };
  stream._setSize = (cols: number, rows: number) => {
    stream.columns = cols;
    stream.rows = rows;
    stream.emit("resize");
  };
  if (tty?.onRawMode) {
    stream.setRawMode = (flag: boolean) => {
      tty.onRawMode!(flag);
      return stream;
    };
  }
  // Node switches a readable to flowing mode when the first 'data' listener
  // attaches; flush on a microtask so the listener is registered first. A
  // 'readable' listener keeps the handle reading in paused mode — both count
  // toward _hasRef through the state above.
  stream.on("newListener", (event: string) => {
    if (event === "data" && !flowing) {
      flowing = true;
      queueMicrotask(() => {
        while (pending.length > 0) stream.emit("data", pending.shift());
      });
    }
    if (event === "readable") readableListeners++;
  });
  stream.on("removeListener", (event: string) => {
    if (event === "readable") readableListeners = Math.max(0, readableListeners - 1);
  });
  return stream;
};

/**
 * POSIX signal number → exit status (128 + n), the code a process reports
 * when a fatal signal's default action runs. `null` for signals that cannot
 * be caught or have no default exit status in this table.
 */
const SIGNAL_NUMBERS: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGBUS: 7,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGSEGV: 11,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
  SIGSTKFLT: 16,
  SIGCHLD: 17,
  SIGCONT: 18,
  SIGSTOP: 19,
  SIGTSTP: 20,
  SIGTTIN: 21,
  SIGTTOU: 22,
  SIGURG: 23,
  SIGXCPU: 24,
  SIGXFSZ: 25,
  SIGVTALRM: 26,
  SIGPROF: 27,
  SIGWINCH: 28,
  SIGIO: 29,
  SIGPWR: 30,
  SIGSYS: 31,
};

/** Signals that terminate the process when unhandled (Node default action). */
const FATAL_SIGNALS = new Set([
  "SIGHUP",
  "SIGINT",
  "SIGQUIT",
  "SIGILL",
  "SIGTRAP",
  "SIGABRT",
  "SIGBUS",
  "SIGFPE",
  "SIGSEGV",
  "SIGPIPE",
  "SIGALRM",
  "SIGTERM",
  "SIGSTKFLT",
  "SIGXCPU",
  "SIGXFSZ",
  "SIGVTALRM",
  "SIGPROF",
  "SIGSYS",
]);

/**
 * Deliver `signal` to the process shim the way Node's signal handling does:
 * emit the signal event; when nothing listens and the signal's default
 * action is fatal, exit with 128 + signo. Returns true when the signal was
 * delivered (always true — the exit is performed via `process.exit`, which
 * throws ProcessExit in the worker context).
 */
export const deliverProcessSignal = (
  proc: { emit: (event: string, ...args: unknown[]) => boolean; exit: (code?: number) => unknown },
  signal: string,
): void => {
  const handled = proc.emit(signal);
  if (handled || !FATAL_SIGNALS.has(signal)) return;
  const signo = SIGNAL_NUMBERS[signal];
  if (signo === undefined) return;
  proc.exit(128 + signo);
};

type MemUsage = {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
};

const memoryUsage = (): MemUsage => {
  const chromeMem = (performance as any).memory;
  if (chromeMem) {
    return {
      heapTotal: chromeMem.totalHeapSize,
      heapUsed: chromeMem.usedHeapSize,
      // ponytail: no reliable source for these fields; keep them zero as best-effort values
      external: 0,
      // ponytail: ditto — no browser API exposes ArrayBuffer allocation accounting
      arrayBuffers: 0,
      rss: chromeMem.totalHeapSize,
    };
  }
  return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
};

/**
 * A "real-ish" `process` shared by every bundled node app in this container.
 * Unlike a static polyfill, `stdout`/`stderr` writes are wired to the
 * caller-supplied callbacks (the shell's own stdout/stderr) so `console.log`
 * (which routes through `process.stdout.write` in most node builds) and
 * direct `process.stdout.write` calls both surface in the terminal instead of
 * being silently discarded.
 */
export const createProcessShim = (options: ProcessShimOptions = {}) => {
  let cwd = options.cwd ?? "/";
  const startedAt = performance.now();

  const hrtime = Object.assign(
    (prev?: [number, number]): [number, number] => {
      if (prev !== undefined) {
        // Node's validateTuple: the argument must be a 2-element Array of
        // numbers — anything else is a synchronous ERR_INVALID_ARG_TYPE.
        if (!Array.isArray(prev)) {
          throw Object.assign(
            new TypeError(
              `The "time" argument must be an instance of Array.${describeReceived(prev)}`,
            ),
            { code: "ERR_INVALID_ARG_TYPE" },
          );
        }
        // Node: `new ERR_OUT_OF_RANGE('time', 2, time.length)` —
        // 'The value of "time" is out of range. It must be 2. Received N'.
        if (prev.length !== 2) {
          throw Object.assign(
            new RangeError(
              `The value of "time" is out of range. It must be 2. Received ${prev.length}`,
            ),
            { code: "ERR_OUT_OF_RANGE" },
          );
        }
        // Node does not validate the tuple's element types — non-numbers
        // just produce NaN diffs.
      }
      const elapsedMs = performance.now() - startedAt;
      const sec = Math.floor(elapsedMs / 1000);
      const nsec = Math.floor((elapsedMs % 1000) * 1e6);
      if (!prev) return [sec, nsec];
      // Node borrows so the nanoseconds component stays non-negative.
      let ds = sec - prev[0];
      let dns = nsec - prev[1];
      if (dns < 0) {
        ds -= 1;
        dns += 1e9;
      }
      return [ds, dns];
    },
    { bigint: () => BigInt(Math.round((performance.now() - startedAt) * 1e6)) },
  );

  let exiting = false;
  // Node's setUncaughtExceptionCaptureCallback: when set, it *replaces* the
  // 'uncaughtException' emit (listeners are not called and the default crash
  // is skipped). Wired into the emit() override below.
  let uncaughtExceptionCapture: ((err: unknown) => void) | null = null;

  // nextTick queue: drained after the microtasks already queued when the first
  // tick is scheduled, and nested ticks join the same drain (Node runs the
  // whole tick queue before returning to promise jobs).
  const tickQueue: Array<() => void> = [];
  let tickScheduled = false;
  const drainTicks = () => {
    try {
      while (tickQueue.length > 0) tickQueue.shift()!();
    } finally {
      tickScheduled = false;
      if (tickQueue.length > 0) {
        tickScheduled = true;
        queueMicrotask(drainTicks);
      }
    }
  };

  // `process.exitCode` accepts only integer-ish values (or a numeric string);
  // anything else throws like Node — ERR_INVALID_ARG_TYPE for non-numbers,
  // ERR_OUT_OF_RANGE for non-integral numbers (Node's
  // internal/process/per_thread.js: validateNumber then validateInteger).
  let exitCode: number | undefined;
  const validateExitCode = (code: unknown): number | undefined => {
    if (code === undefined || code === null) return undefined;
    if (typeof code === "number") {
      if (!Number.isInteger(code)) {
        throw Object.assign(
          new TypeError(
            `The value of "code" is out of range. It must be an integer. Received ${formatReceivedValue(code)}`,
          ),
          { code: "ERR_OUT_OF_RANGE" },
        );
      }
      return code;
    }
    if (typeof code === "string") {
      const trimmed = code.trim();
      if (!/^[+-]?\d+$/.test(trimmed)) {
        throw Object.assign(
          new TypeError(
            `The "code" argument must be of type number. Received type string ('${code}')`,
          ),
          { code: "ERR_INVALID_ARG_TYPE" },
        );
      }
      return Number(trimmed);
    }
    if (typeof code === "object") {
      throw Object.assign(
        new TypeError(
          `The "code" argument must be of type number. Received ${formatReceivedValue(code)}`,
        ),
        { code: "ERR_INVALID_ARG_TYPE" },
      );
    }
    throw Object.assign(
      new TypeError(
        `The "code" argument must be of type number. Received type ${typeof code} (${formatReceivedValue(code)})`,
      ),
      { code: "ERR_INVALID_ARG_TYPE" },
    );
  };

  const queueTick = (fn: (...args: unknown[]) => void, ...args: unknown[]) => {
    if (typeof fn !== "function") {
      const err = new TypeError(
        `The "callback" argument must be of type function. Received ${
          fn === null || fn === undefined ? String(fn) : `type ${typeof fn}`
        }`,
      ) as TypeError & { code: string };
      err.code = "ERR_INVALID_ARG_TYPE";
      throw err;
    }
    if (process._exiting) return;
    tickQueue.push(() => fn(...args));
  };

  const stdin = createStdinStream(options.tty);
  const stdout = createStdioStream(options.onStdout, options.tty);
  const stderr = createStdioStream(options.onStderr, options.tty);

  const process = Object.assign(new EventEmitter(), {
    // Node's error text says `Cannot delete property 'exitCode' of #<process>`;
    // the object stringifies via its constructor, so name the class.
    constructor: ProcessShim,
    /** Validating accessor — defined below (Object.assign drops accessors). */
    exitCode: undefined as number | undefined,
    env: createEnv(options.env),
    platform: "browser" as const,
    arch: detectArch(),
    argv: options.argv ?? ["node", "/entry.js"],
    argv0: "node",
    execArgv: [] as string[],
    // Best-effort executable path — there is no real node binary on disk,
    // but tools read execPath for re-spawn/shebang logic.
    execPath: "/usr/local/bin/node",
    // Track an actively-maintained LTS line: tools gate on `process.version`
    // (e.g. rspack requires >=20.19 or >=22.12), and 22.0.0 fails those checks
    // even when the shimmed APIs they actually call are present.
    version: BOLO_NODE_VERSION,
    versions: {
      node: BOLO_NODE_VERSION.slice(1),
      // The de-facto browser-node runtime detection marker: webcontainer-aware
      // packages (astro's compiler-binding, rolldown's wasi fallback, and the
      // napi-rs wasm32-wasi loader class) gate their browser-capable binding
      // path on `process.versions.webcontainer` being truthy. bolo is a
      // webcontainer-class runtime — same architectural contract — so the
      // marker is honest attribution, and it is what lets those packages
      // reach their wasm fallback bindings through the node:wasi shim.
      webcontainer: BOLO_NODE_VERSION.slice(1),
    },
    release: { name: "node", version: BOLO_NODE_VERSION.slice(1) },
    features: {
      inspector: false,
      debug: false,
      uv: false,
      ipv6: false,
      tls: false,
      tls_alpn: false,
      tls_sni: false,
      tls_ocsp: false,
      cached_builtins: true,
    },
    config: {
      target_defaults: {} as Record<string, unknown>,
      variables: {} as Record<string, unknown>,
    },
    browser: true,
    pid: 1,
    ppid: 0,
    title: "bolo",
    /** Runs queued nextTick callbacks now; the host calls it after each macrotask callback. */
    drainTicks: () => drainTicks(),
    /** True once 'exit' has begun; Node ignores nextTick callbacks scheduled after that. */
    _exiting: false,
    nextTick: (fn: (...args: unknown[]) => void, ...args: unknown[]) => {
      queueTick(fn, ...args);
      if (!tickScheduled) {
        tickScheduled = true;
        queueMicrotask(drainTicks);
      }
    },
    /**
     * Queue a tick without arming the microtask fallback drain. The process
     * worker's event loop calls this for nextTick()s scheduled inside a loop
     * callback: Node holds the tick queue across a throwing callback, and
     * the loop's own drainTicks (after each non-throwing callback, plus the
     * beforeExit drains) owns delivery in that window.
     */
    _nextTickDeferred: (fn: (...args: unknown[]) => void, ...args: unknown[]) => {
      queueTick(fn, ...args);
    },
    cwd: () => cwd,
    chdir: (dir: string) => {
      cwd = dir;
    },
    exit: (code?: number | string): never => {
      if (code !== undefined) {
        // Validate before emitting anything — Node throws synchronously.
        const normalized = validateExitCode(code);
        process.exitCode = normalized;
      }
      // Node: process.exit() inside an 'exit' handler just re-asserts the
      // pending exit — the handlers already ran, recursion is a no-op.
      if (process._exiting) throw new ProcessExit(process.exitCode ?? 0);
      try {
        process.emit("exit", process.exitCode ?? 0);
      } catch (err) {
        if (!(err instanceof ProcessExit)) throw err;
      }
      // Node ends exit() in reallyExit() — a user override that returns
      // (test-process-really-exit) lets the script continue to natural
      // completion instead of unwinding.
      return process.reallyExit(process.exitCode ?? 0);
    },
    // process.reallyExit: exit NOW — no 'exit' handlers, no stdio flush wait.
    // The worker catches ProcessExit and finishes without emitting 'exit'.
    reallyExit: (code?: number | string): never => {
      if (code !== undefined) process.exitCode = validateExitCode(code);
      throw new ProcessExit(process.exitCode ?? 0);
    },
    hrtime,
    stdout,
    stderr,
    stdin,
    /**
     * Host-side winsize update (the worker's RESIZE message): refresh
     * columns/rows on all three stdio streams and emit 'resize' on each —
     * Node's tty.WriteStream resize event. Host code only; not part of the
     * public process surface.
     */
    _ttyResize: (cols: number, rows: number) => {
      stdin._setSize(cols, rows);
      stdout._setSize?.(cols, rows);
      stderr._setSize?.(cols, rows);
    },
    umask: () => 0,
    uptime: () => (performance.now() - startedAt) / 1000,
    memoryUsage: Object.assign(memoryUsage, {
      rss: () => (performance as any).memory?.totalHeapSize ?? 0,
    }),
    emitWarning: (
      warning: string | Error,
      optsOrType?: EmitWarningOptions | string,
      code?: string,
      ctor?: new (message: string) => Error,
    ) => {
      let type = "Warning";
      let warnCode: string | undefined;
      let WarnCtor = ctor;
      let detail: string | undefined;
      if (typeof optsOrType === "string") {
        type = optsOrType;
        warnCode = code;
      } else if (optsOrType && typeof optsOrType === "object") {
        type = optsOrType.type ?? type;
        warnCode = optsOrType.code;
        WarnCtor = optsOrType.ctor;
        detail = optsOrType.detail;
      }
      const err =
        warning instanceof Error
          ? warning
          : WarnCtor
            ? new WarnCtor(String(warning))
            : new Error(String(warning));
      if (type !== "Warning" || !(warning instanceof Error)) err.name = type;
      if (warnCode !== undefined) (err as Error & { code?: string }).code = warnCode;
      if (detail !== undefined) (err as Error & { detail?: string }).detail = detail;
      process.emit("warning", err);
      // Node prints warnings to stderr by default (no --no-warnings flag here).
      const detailSuffix = detail ? `\n${detail}` : "";
      process.stderr.write(`(node:${process.pid}) ${type}: ${err.message}${detailSuffix}\n`);
    },
    setUncaughtExceptionCaptureCallback: (cb: ((err: unknown) => void) | null) => {
      if (cb !== null && typeof cb !== "function") {
        const err = new TypeError(
          `The "fn" argument must be of type function or null.${describeReceived(cb)}`,
        ) as TypeError & { code: string };
        err.code = "ERR_INVALID_ARG_TYPE";
        throw err;
      }
      uncaughtExceptionCapture = cb;
    },
    hasUncaughtExceptionCaptureCallback: () => uncaughtExceptionCapture !== null,
    getBuiltinModule: (name: string): unknown => options.getBuiltinModule?.(stripNodePrefix(name)),
  });

  // `process.domain` — Node defines it as a writable slot that is `null`
  // outside any domain; the domain shim's enter/exit keep it in sync.
  Object.defineProperty(process, "domain", {
    enumerable: true,
    configurable: true,
    writable: true,
    value: null,
  });

  // `Object.assign` copies accessor *values*, not the accessor itself — define
  // `exitCode` as a real validating accessor afterwards.
  Object.defineProperty(process, "exitCode", {
    enumerable: true,
    // Node: `delete process.exitCode` throws "Cannot delete property …".
    configurable: false,
    get: () => exitCode,
    set: (code: number | string | undefined | null) => {
      exitCode = validateExitCode(code);
    },
  });

  // 'exit' fires at most once, whether triggered by process.exit() or by the
  // embedder at natural completion.
  const emit = process.emit.bind(process) as (event: string, ...args: unknown[]) => boolean;
  process.emit = ((event: string, ...args: unknown[]) => {
    if (event === "exit") {
      if (exiting) return false;
      exiting = true;
      process._exiting = true;
    }
    // The capture callback replaces the 'uncaughtException' emit entirely —
    // listeners are not invoked and the host's default crash path is skipped.
    if (event === "uncaughtException" && uncaughtExceptionCapture) {
      uncaughtExceptionCapture(args[0]);
      return true;
    }
    return emit(event, ...args);
  }) as typeof process.emit;

  return process;
};

export type ProcessShim = ReturnType<typeof createProcessShim>;
