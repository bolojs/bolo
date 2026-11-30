/**
 * Shared types for the parity harness.
 *
 * The results schema mirrors the compat harness / site data shape
 * (`meta`, `columns`, `rows`) so the frontend rendering path can be reused:
 * each row is one probe, each column one runtime, each cell one measurement.
 */

export type RuntimeId = "bolo" | "webcontainer" | "almostnode";

/**
 * Cell states.
 *
 * - `pass` — the probe's assertions held.
 * - `flaky` — the probe failed once and passed on the automatic retry. The
 *   capability exists but the measurement is not trustworthy; never fold it
 *   into a plain pass without saying so.
 * - `partial` — the capability works but deviates from what the probe asked
 *   for (e.g. the runtime's package resolver floated off the pinned version).
 * - `fail` — the probe's assertions did not hold.
 * - `unsupported` — the runtime has no equivalent capability. Information,
 *   not a defect.
 * - `skip` — deliberately not run.
 * - `error` — the probe could not be evaluated at all (e.g. boot failed).
 */
export type CellStatus = "pass" | "flaky" | "partial" | "fail" | "unsupported" | "skip" | "error";

export interface FileTree {
  [path: string]: FileNode | DirectoryNode;
}

export interface FileNode {
  file: { contents: string | Uint8Array };
}

export interface DirectoryNode {
  directory: FileTree;
}

/** Handle to a running process, normalized across runtimes. */
export interface ProcHandle {
  /** Combined stdout+stderr chunks as they arrive. */
  output: ReadableStream<string>;
  /** Resolves with the process exit code (may never resolve for servers). */
  exit: Promise<number>;
  /** Best-effort kill; runtimes that cannot kill resolve exit with -1. */
  kill(): void;
}

export interface RuntimeAdapter {
  readonly id: RuntimeId;
  /**
   * Absolute path of the runtime's working directory inside its virtual
   * filesystem. Probes build absolute paths from it so the same probe text
   * works on runtimes whose root differs (bolo: /home/parity, WebContainers:
   * /project, almostnode: /).
   */
  readonly root: string;
  /** Boots the runtime to interactive state. Timed by the runner. */
  boot(): Promise<void>;
  /** Mounts a file tree into the runtime's filesystem root. */
  mount(tree: FileTree): Promise<void>;
  /** Spawns a command; used for `node`, `npm`, and dev servers. */
  spawn(cmd: string, args: string[]): Promise<ProcHandle>;
  /**
   * How the runtime's dev server comes up. `prestarted` means the runtime
   * boots the server before `npm run dev` (so N005 measures first transform
   * work rather than process startup); `spawned` means the command itself
   * starts the server.
   */
  readonly devServerMode?: "prestarted" | "spawned";
  /** The preview update mechanism exposed to embedding applications. */
  readonly hmrMode?: "module" | "full-reload";
  /**
   * URL of the runtime's dev server, if it exposes one. Resolves with the
   * first `server-ready` announcement (bolo's built-in vite preview, a
   * WebContainers `npm run dev`, ...). Runtimes without a dev server reject.
   */
  devServerUrl(): Promise<string>;
  /** Shuts the runtime down and releases its workers/sandboxes. */
  teardown(): Promise<void>;
}

export interface ProbeDefinition {
  /** Stable id, e.g. PARITY-N001. */
  id: string;
  /** Human label shown in the report. */
  name: string;
  /** What the probe asserts, one paragraph. */
  description: string;
  /** Probe category, used for grouping in the report. */
  stage: "boot" | "fs" | "install" | "dev-server" | "runtime" | "network" | "lifecycle";
  /** Files mounted before the probe runs (relative to the container root). */
  fixture?: FileTree;
  /** Per-probe deadline in ms. */
  timeoutMs: number;
  /**
   * The probe body. Receives the booted adapter and helpers; returns the
   * expected value, or throws to fail. `unsupported` errors mark the cell
   * as a first-class unsupported rather than a failure.
   */
  run: (ctx: ProbeContext) => Promise<ProbeOutcome>;
}

export interface ProbeContext {
  adapter: RuntimeAdapter;
  /** Waits `ms`, plus runs `until` every 50ms until it resolves or deadline. */
  deadlineMs: number;
}

/** A probe either returns data or throws {UnsupportedError} / any error. */
export type ProbeOutcome = Record<string, unknown>;

export class UnsupportedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnsupportedError";
  }
}

export interface ProbeCell {
  status: CellStatus;
  /** ms from probe start to completion; absent for unsupported/skip. */
  durationMs?: number;
  /** Probe-produced measurement payload (timings, output samples). */
  data?: Record<string, unknown>;
  note?: string;
  /** How many attempts were needed (1 = no retry needed). */
  attempts?: number;
}

export interface ProbeRow {
  id: string;
  name: string;
  stage: string;
  description: string;
  cells: Record<RuntimeId, ProbeCell>;
}

export interface ParityColumn {
  key: RuntimeId;
  label: string;
  version: string;
  measured: boolean;
}

export interface ParityReport {
  meta: {
    generatedAt: string;
    harness: string;
    userAgent: string;
    crossOriginIsolated: boolean;
  };
  columns: ParityColumn[];
  rows: ProbeRow[];
  /** Aggregate timing comparison per runtime (boot, first preview, etc). */
  timings: Record<RuntimeId, Record<string, number>>;
}
