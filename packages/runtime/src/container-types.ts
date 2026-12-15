import type { SandboxBackend } from "./sandbox-backend.js";
import type { ContainerCheckpoint } from "./checkpoint.js";
import type { ShellService } from "./shell-service.js";
import type { WasmRegistry } from "@bolojs/node-runtime-shims";
import type { VfsBus } from "@bolojs/fs";
import type { ReplResult } from "./repl-service.js";
import type { PreviewServerRegistration } from "./preview-server.js";

/**
 * Public API types for the bolo `boot()` API.
 *
 * Mirrors a WebContainers-compatible subset with explicit v1.0 scope limits
 * (no symlinks, no stat/lstat, no stdin).
 */

// ── Boot options ──────────────────────────────────────────────────────

export interface BootOptions {
  coep?: "require-corp" | "credentialless" | "none";
  workdirName?: string;
  forwardPreviewErrors?: boolean | "exceptions-only";
  /** Custom sandbox backend (e.g. QuickJSSandbox for resource caps). Default: IframeSandbox. */
  sandbox?: SandboxBackend;
  /** Skip sandboxing entirely. Only for trusted code. */
  dangerouslyAllowSameOrigin?: boolean;
  /** Inject a pre-configured shell service (e.g. custom net backend). */
  shellService?: ShellService;
  /**
   * Override the WASM tool registry used for `child_process` dispatch and
   * direct shell commands. Default: the curated registry (`esbuild`, `swc`)
   * bound to the container VFS. Pass a custom `createWasmRegistry()` (after
   * `registerWasmTool` calls) to extend or replace the tool set.
   */
  wasmRegistry?: WasmRegistry;
  /** Override VfsBus construction (e.g. seed from a pre-warmed OPFS snapshot). */
  vfsFactory?: () => VfsBus;
  /**
   * Optional framework preview adapters mounted in the service-worker sandbox.
   * When omitted, the built-in Vite and Next adapters retain their current
   * `/__preview/` and `/__next/` behavior. Supplying this array replaces those
   * defaults, making framework support explicitly composable.
   */
  previewServers?: PreviewServerRegistration[];
  /**
   * Resume from a ContainerCheckpoint produced by container.checkpoint().
   * Session-local trusted input only — persisting checkpoints to
   * user-writable storage (OPFS, IndexedDB) requires integrity checks that
   * are not implemented yet. When workdirName is also set it must equal the
   * checkpoint's workdir; when unset, the checkpoint's workdir is used.
   */
  resume?: ContainerCheckpoint;
  /**
   * Absolute URL path to the ServiceWorker script (e.g. "/sw.js" for root
   * deploys, "/demo/sw.js" when mounted under a sub-path). Default: "/sw.js".
   * Scope is derived from the directory the script lives in.
   */
  swPath?: string;
}

// ── Virtual filesystem tree ───────────────────────────────────────────

export type FileSystemTree = Record<string, FileNode | DirectoryNode>;

export interface FileNode {
  file: { contents: string | Uint8Array | ReadableStream<Uint8Array> };
}

export interface DirectoryNode {
  directory: FileSystemTree;
}

// ── Container API ─────────────────────────────────────────────────────

export interface BrowserContainer {
  readonly fs: FileSystemAPI;
  readonly workdir: string;
  spawn(command: string, args?: string[], options?: SpawnOptions): Process;
  mount(tree: FileSystemTree): Promise<void>;
  on(event: "port", listener: PortListener): Unsubscribe;
  on(event: "server-ready", listener: ServerReadyListener): Unsubscribe;
  export(): Promise<FileSystemTree>;
  checkpoint(): Promise<ContainerCheckpoint>;
  teardown(): Promise<void>;
  startRepl(): Promise<void>;
  evalRepl(code: string): Promise<ReplResult>;
  exitRepl(): void;
}

// ── Filesystem API (fs.promises style) ────────────────────────────────

export interface FileSystemAPI {
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string | Uint8Array): Promise<void>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  rm(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readdir(path: string, options?: { withFileTypes?: boolean }): Promise<string[] | DirEnt[]>;
  rename(oldPath: string, newPath: string): Promise<void>;
  watch(
    path: string,
    options?: { recursive?: boolean },
    listener?: (event: "rename" | "change", filename: string) => void,
  ): Watcher;
}

export interface DirEnt {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

// ── Process handle ────────────────────────────────────────────────────

/**
 * Terminal (pty) attachment for a spawned process. The host owns the line
 * discipline on its side of `Process.input`/`Process.output`; the guest's
 * stdio reports isTTY with `cols`×`rows`, `Process.resize` delivers
 * winsize + SIGWINCH, and `process.stdin.setRawMode` calls inside the guest
 * surface here through `onRawMode`.
 */
export interface TerminalOptions {
  cols: number;
  rows: number;
  /** Guest called `setRawMode(flag)` — flip the host line discipline to match. */
  onRawMode?: (raw: boolean) => void;
}

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeout?: number;
  httpShimOptions?: { onPortEvent?: (event: string, data: { port: number; url?: string }) => void };
  /** Attach a terminal to the process's stdio (pty semantics). */
  terminal?: TerminalOptions;
}

export interface Process {
  exit: Promise<number>;
  output: ReadableStream<string>;
  /** Write to the process's stdin; close it to deliver EOF ('end'). */
  input: WritableStream<Uint8Array | string>;
  kill(): void;
  /** Update the attached terminal's winsize (no-op without `terminal`). */
  resize(cols: number, rows: number): void;
  /**
   * Deliver a POSIX signal ("SIGINT", "SIGTERM", …) with Node semantics:
   * the guest emits the signal event and runs its default action (exit
   * 128 + signo) when nothing listens. "SIGKILL"/"SIGSTOP" cannot be
   * caught and behave like `kill()`.
   */
  signal(signal: string): void;
  /** Unique numeric pid — also exposed as `process.pid` inside the guest. */
  readonly pid: number;
  /**
   * Signal that terminated the process when the host killed it
   * (`kill()` reports "SIGKILL"); null for exits the guest initiated —
   * including signal-driven exits, which surface as exit code 128 + signo.
   */
  signalCode: string | null;
}

// ── Watcher ───────────────────────────────────────────────────────────

export interface Watcher {
  close(): void;
}

// ── Event listeners ───────────────────────────────────────────────────

export type PortListener = (port: number, type: "open" | "close", url: string) => void;
export type ServerReadyListener = (port: number, url: string) => void;
export type Unsubscribe = () => void;
