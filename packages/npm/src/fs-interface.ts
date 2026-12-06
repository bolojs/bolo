import type { VfsBus } from "@bolojs/fs";

/**
 * The minimal filesystem surface the package manager needs — the single
 * hard coupling point for dual-platform (browser/server) operation per the
 * pm-platform audit. Everything else in the package (fetch, memfs internals,
 * lockfile logic) is already platform-agnostic.
 *
 * Browser: adapt a VfsBus with {@link toPmFs} (or pass the VfsBus directly —
 * it is auto-detected and wrapped). Server: use `createNodePmFs` from the
 * `./node` subpath, backed by node:fs. This is the one-implementation
 * hypothesis made concrete: the pm logic never changes across platforms,
 * only this injection does.
 */
export interface PmFs {
  existsSync(path: string): boolean;
  mkdirSync(path: string, options?: { recursive?: boolean }): void;
  symlinkSync(target: string, path: string, type?: string): void;
  writeFileSync(path: string, data: string | Uint8Array): void;
  readFileSync(path: string, encoding?: string): Uint8Array | string;
  lstatSync(path: string): unknown;
  unlinkSync(path: string): void;
  rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  /** Async write — on VfsBus this is the persistence-aware path (OPFS flush);
   * on node it is fs/promises.writeFile. Used for lockfile/manifest writes. */
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
}

/** Structural check: a VfsBus exposes the memfs layer as `.hot`. */
export const isVfsBus = (input: unknown): input is VfsBus =>
  typeof input === "object" &&
  input !== null &&
  "hot" in input &&
  typeof (input as { hot?: unknown }).hot === "object";

/** Wrap a VfsBus as a PmFs — flattens the `.hot` memfs layer to top level. */
export const vfsBusPmFs = (vfs: VfsBus): PmFs => ({
  existsSync: (path) => vfs.hot.existsSync(path),
  mkdirSync: (path, options) => {
    vfs.hot.mkdirSync(path, options);
  },
  symlinkSync: (target, path, type) => {
    vfs.hot.symlinkSync(target, path, type as never);
  },
  writeFileSync: (path, data) => {
    vfs.hot.writeFileSync(path, data as never);
  },
  readFileSync: (path, encoding) =>
    encoding
      ? (vfs.hot.readFileSync(path, encoding as never) as string)
      : (vfs.hot.readFileSync(path) as Uint8Array),
  lstatSync: (path) => vfs.hot.lstatSync(path),
  unlinkSync: (path) => {
    vfs.hot.unlinkSync(path);
  },
  rmSync: (path, options) => {
    vfs.hot.rmSync(path, options);
  },
  writeFile: (path, content) => vfs.writeFile(path, content as never),
});

/**
 * Accept either a raw VfsBus (browser consumers today) or an already-shaped
 * PmFs (server consumers, tests) and normalize to PmFs. Detection is
 * structural so neither side needs to know about the other.
 */
export const toPmFs = (input: PmFs | VfsBus): PmFs => (isVfsBus(input) ? vfsBusPmFs(input) : input);
