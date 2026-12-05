import {
  WASI as BrowserWasi,
  ConsoleStdout,
  File,
  OpenFile,
  PreopenDirectory,
} from "@bjorn3/browser_wasi_shim";

/**
 * node:wasi shim over `@bjorn3/browser_wasi_shim` (MIT/Apache-2.0).
 *
 * Node's WASI host API is the entry point every wasm32-wasi napi-rs or
 * emscripten binding uses to instantiate in Node — the whole wasm-bindings
 * package class (@bruits/satter in astro, Grain, burn, rspack's wasm
 * binding) goes through `new WASI(...)`, `wasiImport`, and `start` /
 * `initialize`. The browser WASI runtime implements the snapshot_preview1
 * host functions; this wrapper translates Node's option shapes:
 *
 * - `env` is an object in Node, a `KEY=VALUE` string list in WASI,
 * - `preopens` maps guest paths to host paths in Node; here host paths are
 *   honest empty in-memory directories for now — bindings that actually
 *   read files through them fail inside the wasm with WASI errno, not at
 *   import time (vfs-backed preopens are the follow-up seam),
 * - `returnOnExit` matches Node's default of converting proc_exit into a
 *   thrown WASIProcExit carrying the code, which `start` reports back.
 */

const stdinBytes = new File(new Uint8Array(0));

export interface WasiShimOptions {
  readonly args?: readonly string[];
  readonly env?: Record<string, string | undefined>;
  readonly preopens?: Record<string, string>;
  readonly version?: string;
  readonly returnOnExit?: boolean;
}

class WASI {
  private inner: InstanceType<typeof BrowserWasi> | undefined;
  private readonly args: string[];
  private readonly env: string[];
  private readonly preopens: Record<string, string>;
  readonly returnOnExit: boolean;

  constructor(options: WasiShimOptions = {}) {
    const version = options.version ?? "preview1";
    if (version !== "preview1" && version !== "unstable") {
      const err = new Error(
        `The argument 'version' must be one of: 'preview1', 'unstable'. Received '${version}'`,
      ) as Error & { code: string };
      err.code = "ERR_INVALID_ARG_VALUE";
      throw err;
    }
    this.args = ["wasi", ...(options.args ?? [])].map(String);
    this.env = Object.entries(options.env ?? {}).map(([k, v]) => `${k}=${v ?? ""}`);
    this.preopens = { ...(options.preopens ?? {}) };
    this.returnOnExit = options.returnOnExit ?? true;
  }

  private ensureInner(): InstanceType<typeof BrowserWasi> {
    if (!this.inner) {
      const writeStdout = (buffer: Uint8Array) => {
        try {
          // Pipe wasm stdout into the container's process stdout.
          const proc = (globalThis as { process?: { stdout?: { write: (s: string) => unknown } } })
            .process;
          proc?.stdout?.write(new TextDecoder().decode(buffer));
        } catch {
          // stdout is best-effort diagnostics — never break the wasm over it.
        }
        return buffer.byteLength;
      };
      const fds = [
        new OpenFile(stdinBytes),
        new ConsoleStdout(writeStdout),
        new ConsoleStdout(writeStdout),
      ];
      for (const guest of Object.keys(this.preopens)) {
        // Honest empty preopen: the directory exists (so fdstat/path_open of
        // the preopen root succeed) but carries no host files yet.
        fds.push(new PreopenDirectory(guest, new Map()) as never);
      }
      this.inner = new BrowserWasi(this.args, this.env, fds as never);
    }
    return this.inner;
  }

  get wasiImport(): Record<string, unknown> {
    return this.ensureInner().wasiImport as unknown as Record<string, unknown>;
  }

  start(instance: { exports: Record<string, unknown> }): number {
    const exp = instance?.exports;
    if (!exp || typeof exp.memory !== "object" || typeof exp._start !== "function") {
      const err = new Error(
        "The instance exports must include memory and _start for WASI.start()",
      ) as Error & { code: string };
      err.code = "ERR_INVALID_ARG_TYPE";
      throw err;
    }
    return this.ensureInner().start(instance as never) as number;
  }

  initialize(instance: { exports: Record<string, unknown> }): void {
    const exp = instance?.exports;
    if (!exp || typeof exp.memory !== "object") {
      const err = new Error(
        "The instance exports must include memory for WASI.initialize()",
      ) as Error & { code: string };
      err.code = "ERR_INVALID_ARG_TYPE";
      throw err;
    }
    this.ensureInner().initialize(instance as never);
  }
}

export const createWasiShim = () => ({ WASI });

export default createWasiShim();
