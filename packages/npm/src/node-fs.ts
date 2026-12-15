import {
  existsSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  lstatSync,
  unlinkSync,
  rmSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import type { PmFs } from "./fs-interface.js";

/**
 * Server-side PmFs backed by node:fs — the second half of the dual-platform
 * story. Same package-manager logic, same lockfile format, same virtual-store
 * layout; only the filesystem injection differs. Imported through the
 * `./node` subpath so browser bundles never see the node:fs imports.
 *
 * Note symlink type: node accepts "dir"/"file"/"junction" and on Linux the
 * type is ignored, matching the memfs behavior the browser side relies on.
 */
export const createNodePmFs = (): PmFs => ({
  existsSync: (path) => existsSync(path),
  mkdirSync: (path, options) => {
    mkdirSync(path, options);
  },
  symlinkSync: (target, path, type) => {
    symlinkSync(target, path, type as never);
  },
  writeFileSync: (path, data) => {
    writeFileSync(path, data);
  },
  readFileSync: (path, encoding) =>
    encoding ? readFileSync(path, encoding as never) : (readFileSync(path) as never),
  lstatSync: (path) => lstatSync(path),
  unlinkSync: (path) => {
    unlinkSync(path);
  },
  rmSync: (path, options) => {
    rmSync(path, options);
  },
  writeFile: (path, content) => writeFile(path, content),
});
