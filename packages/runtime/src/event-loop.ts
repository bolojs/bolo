/**
 * Node-style event loop for a process worker: timers phase then check phase
 * (setImmediate), one macrotask per callback, `process.nextTick` queue drained
 * after every callback, liveness from ref'd handles only.
 *
 * Why not the browser's timers directly: the browser orders equal-deadline
 * timers by wall-clock jitter, runs unref'd timers inside a "grace" window, and
 * delivers unhandled-rejection events later than Node does (before the next
 * callback). Owning the loop makes ordering deterministic: timers fire in
 * (expiry, creation-seq) order on a virtual clock that ignores scheduling
 * lateness, and every callback is followed by a real macrotask yield so the
 * browser raises `unhandledrejection` before the next callback runs.
 */

export interface LoopHandle {
  ref(): LoopHandle;
  unref(): LoopHandle;
  hasRef(): boolean;
  refresh(): LoopHandle;
}

interface Entry {
  fn: (...a: unknown[]) => void;
  args: unknown[];
  delay: number;
  repeat: boolean;
  expiry: number;
  seq: number;
  refed: boolean;
  active: boolean;
  running?: boolean;
  handle: LoopHandle;
}

export interface EventLoopDeps {
  now?: () => number;
  /** Runs the nextTick queue (called after every callback). */
  drainTicks?: () => void;
  /** Called when a callback throws. */
  onUncaught: (err: unknown) => void;
  /** True once the process has exited; the loop stops. */
  isExited: () => boolean;
}

/** Lateness above this is real (busy loop), below is our own scheduling slop. */
const LATE_MS = 20;
/**
 * libuv wakes a timer on the first millisecond tick at or after its expiry, so timers
 * and interval re-arms made inside a callback start ~1ms after the nominal expiry
 * (it accumulates along an interval chain). Without it, a re-armed interval ties
 * exactly with older timers and an unref'd interval sneaks in before exit.
 */
const WAKE_LATENESS_MS = 1;

export const createEventLoop = (deps: EventLoopDeps) => {
  const now = deps.now ?? (() => performance.now());
  // Real realm primitives, captured before anything can shadow them.
  const realSet = globalThis.setTimeout.bind(globalThis);
  const realClear = globalThis.clearTimeout.bind(globalThis);

  let seq = 0;
  const timers = new Set<Entry>();
  let immediates: Array<{ fn: () => void; refed: boolean; active: boolean; handle: LoopHandle }> =
    [];

  // Virtual clock: vBase at the (real) moment realBase.
  let vBase = Math.floor(now());
  let realBase = now();
  const clock = () => Math.floor(vBase + (now() - realBase));
  const setClock = (v: number) => {
    vBase = v;
    realBase = now();
  };

  let wake: (() => void) | undefined;
  const poke = () => wake?.();

  const makeHandle = (state: { refed: boolean }, onRefresh?: () => void): LoopHandle => {
    const h: LoopHandle = {
      ref() {
        state.refed = true;
        poke();
        return h;
      },
      unref() {
        state.refed = false;
        // Liveness may have dropped to zero — wake sleepUntilNext so the
        // loop re-evaluates instead of sleeping out its cap.
        poke();
        return h;
      },
      hasRef: () => state.refed,
      refresh() {
        onRefresh?.();
        return h;
      },
    };
    return h;
  };

  const insert = (e: Entry, start: number) => {
    e.expiry = start + e.delay;
    e.seq = seq++;
    e.active = true;
    timers.add(e);
  };

  const addTimer = (
    fn: (...a: unknown[]) => void,
    ms: number | undefined,
    args: unknown[],
    repeat: boolean,
  ) => {
    let delay = Number(ms);
    if (!(delay >= 1 && delay <= 2 ** 31 - 1)) delay = 1;
    delay = Math.trunc(delay);
    const e = { fn, args, delay, repeat, refed: true } as Entry;
    e.handle = makeHandle(e, () => {
      if (e.active) timers.delete(e);
      insert(e, clock());
      poke();
    });
    insert(e, clock());
    poke();
    return e;
  };

  const clear = (h: unknown) => {
    if (!h || typeof h !== "object") return;
    for (const e of timers) {
      if (e.handle === h) {
        e.active = false;
        timers.delete(e);
        poke();
      }
    }
  };

  const setTimeout = (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    addTimer(fn, ms, args, false).handle;
  const setInterval = (fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    addTimer(fn, ms, args, true).handle;

  const setImmediate = (fn: (...a: unknown[]) => void, ...args: unknown[]) => {
    const rec = {
      fn: () => fn(...args),
      refed: true,
      active: true,
      handle: undefined as unknown as LoopHandle,
    };
    rec.handle = makeHandle(rec);
    immediates.push(rec);
    poke();
    return rec.handle;
  };
  const clearImmediate = (h: unknown) => {
    for (const r of immediates) {
      if (r.handle === h) {
        r.active = false;
        poke();
      }
    }
  };

  const hasRefed = () => {
    for (const e of timers) if (e.refed) return true;
    for (const r of immediates) if (r.active && r.refed) return true;
    return false;
  };

  // A real task boundary: promise jobs and the browser's unhandledrejection
  // task must both run before this resolves. A timer alone is not enough (the
  // rejection task is posted on another task source), so hop through a
  // MessageChannel after the timer fires, as the old setImmediate did.
  const hop = (() => {
    try {
      const c = new MessageChannel();
      const q: Array<() => void> = [];
      c.port1.onmessage = () => q.shift()?.();
      return (f: () => void) => {
        q.push(f);
        c.port2.postMessage(0);
      };
    } catch {
      return (f: () => void) => void realSet(f, 0);
    }
  })();
  const yieldTask = () => new Promise<void>((r) => realSet(() => hop(r), 0));

  // >0 while a user callback (timer/immediate fn) is executing. nextTick
  // callers inside that window defer to the loop's own drainTicks so the
  // queue survives a throwing callback like Node's does.
  let callbackDepth = 0;

  const runCallback = async (fn: () => void) => {
    let threw = false;
    callbackDepth++;
    try {
      fn();
    } catch (err) {
      threw = true;
      deps.onUncaught(err);
    } finally {
      callbackDepth--;
    }
    // Node does not drain the nextTick queue after a callback that threw —
    // the fatal-exception path ends the tick, and queued ticks run after the
    // remaining callbacks of the phase (test-timers-immediate-queue-throw).
    if (!threw) {
      try {
        deps.drainTicks?.();
      } catch (err) {
        deps.onUncaught(err);
      }
    }
    setClock(clock()); // fold program time spent in the callback into the virtual clock
    await yieldTask();
    // Our own task yield is not program time: re-anchor so it does not make
    // later timers look overdue (Node fixes `now` for the whole timers phase).
    realBase = now();
  };

  const nextExpiry = () => {
    let min = Infinity;
    // Unref'd timers may fire while other ref'd work keeps the process alive,
    // but they must not fire on their own after liveness has drained.
    const refedWorkExists = hasRefed();
    for (const e of timers) {
      if (!e.running && (e.refed || refedWorkExists) && e.expiry < min) min = e.expiry;
    }
    return min;
  };

  const runTimersPhase = async () => {
    for (;;) {
      if (deps.isExited()) return;
      const t = nextExpiry();
      const real = clock();
      // Only groups the real clock has reached (Node re-checks `now` between lists).
      if (t === Infinity || t > real) return;
      setClock(real - t > LATE_MS ? real : t + WAKE_LATENESS_MS);
      const due = [...timers]
        .filter((e) => e.expiry === t && !e.running)
        .sort((a, b) => a.seq - b.seq);
      for (const e of due) {
        if (deps.isExited()) return;
        if (!e.active) continue;
        if (e.repeat) e.running = true;
        else {
          e.active = false;
          timers.delete(e);
        }
        await runCallback(() => e.fn(...e.args));
        if (e.repeat) {
          e.running = false;
          // Still registered (not cleared from inside its callback): re-arm.
          if (e.active && timers.has(e)) insert(e, clock());
        }
      }
    }
  };

  const runImmediatesPhase = async () => {
    const batch = immediates;
    immediates = [];
    for (const r of batch) {
      if (deps.isExited()) return;
      if (!r.active) continue;
      r.active = false;
      await runCallback(r.fn);
    }
  };

  const sleepUntilNext = () =>
    new Promise<void>((resolve) => {
      const t = nextExpiry();
      const ms = t === Infinity ? 1000 : Math.max(0, t - clock());
      const timer = realSet(() => done(), Math.min(ms, 1000));
      const done = () => {
        wake = undefined;
        realClear(timer);
        resolve();
      };
      wake = done;
    });

  const pumpOnce = async (): Promise<boolean> => {
    await runTimersPhase();
    await runImmediatesPhase();
    if (deps.isExited()) return false;
    if (immediates.some((r) => r.active)) return true;
    await sleepUntilNext();
    return !deps.isExited();
  };

  /** Runs until no ref'd handle remains (or the process exits). */
  const run = async () => {
    // Entering the loop takes ~1ms after the main script (bootstrap -> first
    // iteration): timers made in the first check phase start after main-script timers.
    setClock(clock() + 1);
    while (!deps.isExited() && hasRefed()) {
      if (!(await pumpOnce())) return;
      if (!hasRefed()) return;
    }
  };

  /**
   * Runs the timer/check phases for the lifetime of the process, including
   * while the bundle's top-level module evaluation is still pending. Node's
   * loop is already active during top-level await; starting it only after
   * module evaluation deadlocks any library whose initialization awaits a
   * Node timer or immediate. Liveness is still tracked through ref'd handles
   * by the caller — this pump only provides the execution phases.
   */
  const runContinuously = async () => {
    setClock(clock() + 1);
    while (!deps.isExited()) {
      if (!(await pumpOnce())) return;
    }
  };

  return {
    setTimeout,
    setInterval,
    setImmediate,
    clearTimeout: clear,
    clearInterval: clear,
    clearImmediate,
    hasRefed,
    yieldTask,
    run,
    runContinuously,
    poke,
    /** True while a timer/immediate callback (or its uncaught handler) runs. */
    inCallback: () => callbackDepth > 0,
  };
};
