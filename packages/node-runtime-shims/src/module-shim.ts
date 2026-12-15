import type { VfsBus } from "@bolojs/fs";
import { unsupportedError } from "@bolojs/node-web-shims";

// Same list `unenv/node/module` ships (`builtinModules`), kept in sync with
// its https://github.com/unjs/unenv source rather than importing it, since
// the array itself has no browser dependency.
const BUILTIN_MODULE_NAMES = [
  "assert",
  "assert/strict",
  "async_hooks",
  "buffer",
  "child_process",
  "console",
  "constants",
  "crypto",
  "diagnostics_channel",
  "dns",
  "dns/promises",
  "events",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
  "module",
  "os",
  "path",
  "path/posix",
  "path/win32",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "readline/promises",
  "domain",
  "repl",
  "inspector",
  "trace_events",
  "wasi",
  "stream",
  "stream/consumers",
  "stream/promises",
  "stream/web",
  "string_decoder",
  "timers",
  "timers/promises",
  "tty",
  "url",
  "util",
  "util/types",
  "v8",
  "vm",
  "worker_threads",
  "zlib",
];

// Node builtins with no default browser shim, exposed as pluggable extension
// points. `isBuiltin` still recognizes them, and `require` routes them through
// `getShim` first; if no backend is registered, the error message points to
// `createLiveShimRegistry`.
const PLUGGABLE_BUILTIN_NAMES = ["dgram", "net", "tls", "cluster"];

const dirname = (path: string): string => {
  const idx = path.lastIndexOf("/");
  return idx <= 0 ? "/" : path.slice(0, idx);
};

const joinPath = (...parts: string[]): string => {
  const segments: string[] = [];
  for (const part of parts.join("/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  return `/${segments.join("/")}`;
};

const stripNodePrefix = (specifier: string): string =>
  specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;

export interface ModuleShimOptions {
  readonly vfs: VfsBus;
  /** Resolves a node builtin name (no `node:` prefix) to its live shim, if any. */
  readonly getShim: (builtin: string) => unknown;
  readonly nativeAddonLoader?: (modulePath: string, vfs: VfsBus) => unknown;
}

/**
 * Node's default CJS wrapper. `Module.wrapper` starts as this exact pair and
 * stays mutable: code may prepend to `wrapper[0]` or replace the array
 * wholesale, and every module compiled afterwards must pick the change up
 * (Node compiles each CJS file with `Module.wrap(source)` at require time).
 */
const DEFAULT_WRAPPER: readonly string[] = [
  "(function (exports, require, module, __filename, __dirname) {",
  "\n})",
];

/** Extensions a relative require can resolve to a CommonJS source file. */
const CJS_EXTENSIONS = [".js", ".cjs"];

/**
 * `node:module`'s `createRequire` is normally used for two things in
 * real-world node apps: pulling in `.json` files, and (rarely) a handful of
 * node builtins outside static `import`. Neither needs esbuild's bundle-time
 * resolution, so both are supported synchronously here. Anything else — a
 * dynamic `require()` of an npm package — can't work post-bundle (esbuild
 * resolution is static and async) and fails with a clear, catalogued error
 * rather than a silent 404, per this codebase's compat-reporting contract.
 */
export const createModuleShim = (options: ModuleShimOptions) => {
  const { vfs, getShim, nativeAddonLoader } = options;

  /**
   * Node's `require.cache` is per-`Module` graph, but the browser runtime has
   * one module registry per container; keying by absolute path gives Node's
   * "same file required twice is the same module" semantics.
   */
  const moduleCache = new Map<string, { exports: unknown }>();

  /**
   * Resolves a relative/absolute specifier to a CommonJS source file in the
   * VFS. Node's resolution tries the exact path first, then the extension
   * list (`.js`, `.json`, `.node`), then `<dir>/index.js`.
   */
  /**
   * Resolves a bare npm specifier ("picomatch", "lodash/merge") to an entry
   * file in the VFS, walking ancestor node_modules directories from the
   * requiring file (Node's resolution order). Implements the Node reference
   * behavior for the `exports` field (conditional resolution with the
   * require/node/default condition set, sugar form, exact subpaths, and
   * single-`*` patterns with longest-prefix wins) and falls back to `main`/
   * `index.js` for packages without it. Encapsulation is honored: when
   * `exports` exists, subpaths the map does not expose fail to resolve, as
   * they do in Node.
   */
  type ExportsEntry = string | null | ExportsEntry[] | { [key: string]: ExportsEntry };

  const resolveExportsEntry = (
    entry: ExportsEntry,
    conditions: ReadonlySet<string>,
  ): string | undefined => {
    if (typeof entry === "string") return entry;
    if (entry === null) return undefined;
    if (Array.isArray(entry)) {
      for (const item of entry) {
        const resolved = resolveExportsEntry(item, conditions);
        if (resolved !== undefined) return resolved;
      }
      return undefined;
    }
    if (typeof entry === "object") {
      // Object key order is significant in Node: the first matching
      // condition wins, which is why `default` must come last in practice.
      for (const key of Object.keys(entry)) {
        if (!conditions.has(key)) continue;
        const resolved = resolveExportsEntry(entry[key], conditions);
        if (resolved !== undefined) return resolved;
      }
    }
    return undefined;
  };

  const resolvePackageExports = (
    exportsField: ExportsEntry,
    subpathKey: string,
  ): string | undefined => {
    // require() in Node resolves with require/node/default; browser bundles
    // dual-publish import+require and CJS consumers expect the require arm.
    const conditions = new Set(["require", "node", "default"]);
    if (typeof exportsField === "string" || Array.isArray(exportsField)) {
      // Sugar: the whole field is the "." export.
      return subpathKey === "." ? resolveExportsEntry(exportsField, conditions) : undefined;
    }
    if (exportsField === null || typeof exportsField !== "object") return undefined;
    const keys = Object.keys(exportsField);
    if (keys.every((key) => !key.startsWith("."))) {
      // Conditional sugar for "." only.
      if (subpathKey !== ".") return undefined;
      return resolveExportsEntry(exportsField, conditions);
    }
    // Exact subpath match first (Node: exact matches beat patterns).
    if (subpathKey in exportsField) {
      return resolveExportsEntry(exportsField[subpathKey], conditions);
    }
    // Single-`*` patterns; Node picks the match with the longest prefix.
    let bestKey: string | undefined;
    for (const key of keys) {
      const star = key.indexOf("*");
      if (star === -1) continue;
      const prefix = key.slice(0, star);
      const suffix = key.slice(star + 1);
      if (!subpathKey.startsWith(prefix) || !subpathKey.endsWith(suffix)) continue;
      if (subpathKey.length < prefix.length + suffix.length) continue;
      if (bestKey === undefined || prefix.length > bestKey.slice(0, bestKey.indexOf("*")).length) {
        bestKey = key;
      }
    }
    if (bestKey === undefined) return undefined;
    const star = bestKey.indexOf("*");
    const matched = subpathKey.slice(star, subpathKey.length - (bestKey.length - star - 1));
    const target = resolveExportsEntry(exportsField[bestKey], conditions);
    return target?.replaceAll("*", matched);
  };

  const resolveBarePackageEntry = (specifier: string, from: string): string | undefined => {
    const trace = (globalThis as { __resolveTrace?: string[] }).__resolveTrace;
    const isScoped = specifier.startsWith("@");
    const parts = specifier.split("/");
    const name = isScoped ? parts.slice(0, 2).join("/") : parts[0];
    const subpath = isScoped ? parts.slice(2) : parts.slice(1);
    let dir = dirname(from);
    for (;;) {
      const pkgDir = joinPath(dir, "node_modules", name);
      trace?.push(`probe:${pkgDir}:${vfs.hot.existsSync(pkgDir)}`);
      if (vfs.hot.existsSync(pkgDir)) {
        const pkgJsonPath = joinPath(pkgDir, "package.json");
        let pkgJson: { main?: string; exports?: ExportsEntry } = {};
        if (vfs.hot.existsSync(pkgJsonPath)) {
          try {
            pkgJson = JSON.parse(vfs.hot.readFileSync(pkgJsonPath, "utf8") as string) as {
              main?: string;
              exports?: ExportsEntry;
            };
          } catch {
            // Malformed package.json — treated as absent, matching Node's
            // fallback to the index.js default.
          }
        }
        if (pkgJson.exports !== undefined) {
          const subpathKey = subpath.length > 0 ? `./${subpath.join("/")}` : ".";
          const target = resolvePackageExports(pkgJson.exports, subpathKey);
          trace?.push(`exports:${subpathKey}->${target}`);
          if (target === undefined || !target.startsWith("./")) return undefined;
          // Exports targets are exact files — no extension searching beyond
          // the target itself, but keep the directory-index fallback for
          // sloppy real-world maps.
          return resolveCjsFile(joinPath(pkgDir, target));
        }
        if (subpath.length > 0) {
          const target = joinPath(pkgDir, ...subpath);
          const resolved = resolveCjsFile(target);
          if (resolved !== undefined) return resolved;
          return undefined;
        }
        const main =
          typeof pkgJson.main === "string" && pkgJson.main !== "" ? pkgJson.main : "index.js";
        return resolveCjsFile(joinPath(pkgDir, main));
      }
      if (dir === "/") return undefined;
      dir = dirname(dir);
    }
  };

  const resolveCjsFile = (base: string): string | undefined => {
    const candidates = [base, ...CJS_EXTENSIONS.map((ext) => base + ext)];
    for (const candidate of candidates) {
      if (candidate.endsWith(".json")) continue;
      if (vfs.hot.existsSync(candidate)) return candidate;
    }
    for (const candidate of candidates) {
      if (!candidate.endsWith("/") && vfs.hot.existsSync(candidate)) return candidate;
    }
    for (const ext of CJS_EXTENSIONS) {
      const index = joinPath(base, `index${ext}`);
      if (vfs.hot.existsSync(index)) return index;
    }
    return undefined;
  };

  /**
   * Compiles a CommonJS file the way Node does: the source is wrapped with
   * the *live* `Module.wrapper` (so a program that mutated it before the
   * require sees its own prefix — `test-module-wrap`), the wrapper expression
   * is evaluated to the module function and invoked with this file's
   * `require`/`module`/`__filename`/`__dirname`, and the exports are cached
   * by path so a second require returns the same object.
   */
  /**
   * Node canonicalizes module paths through realpath before resolution —
   * this is what makes pnpm-style symlinked stores work: a package linked at
   * `node_modules/vue` whose real location is `.store/vue@x/node_modules/vue`
   * resolves its own dependencies from the store's inner node_modules, not
   * from the symlink's ancestors. preserve-symlinks is off by default in
   * Node, and the browser runtime follows the default.
   */
  const canonicalize = (path: string): string => {
    try {
      return vfs.hot.realpathSync(path) as string;
    } catch {
      return path;
    }
  };

  const looksLikeEsm = (src: string): boolean => {
    // Cheap structural check: a top-of-line import/export statement that is
    // not inside a comment or string is good enough for the glue-package
    // shapes this path serves (generated napi-rs output has no trickery).
    return /(^|\n)\s*(import\s+[\w{*]|export\s+(\{|const|let|function|class|default))/m.test(src);
  };

  const esmToCjsSource = (src: string): string => {
    // Join physical lines into logical statements: napi-glue style imports
    // span multiple lines (`import {\n  a,\n  b,\n} from 'spec'`). A line
    // whose brace balance is positive continues onto the next.
    const physical = src.split("\n");
    const lines: string[] = [];
    let pending = "";
    let balance = 0;
    for (const pl of physical) {
      pending = pending ? pending + "\n" + pl : pl;
      for (const ch of pl) {
        if (ch === "{") balance += 1;
        else if (ch === "}") balance -= 1;
      }
      if (balance <= 0) {
        lines.push(pending);
        pending = "";
        balance = 0;
      }
    }
    if (pending) lines.push(pending);
    const out: string[] = [];
    const exportAssignments: string[] = [];
    const importRe =
      /^\s*import\s+(?:([\w$]+)\s*,\s*)?(?:\{([\s\S]*?)\})?(?:\*\s+as\s+([\w$]+))?\s*(?:([\w$]+)\s*)?from\s+['"]([^'"]+)['"]\s*;?\s*$/;
    const sideEffectImportRe = /^\s*import\s+['"]([^'"]+)['"]\s*;?\s*$/;
    const exportNamedRe = /^\s*export\s+\{([^}]*)\}\s*;?\s*$/;
    const exportDeclRe = /^\s*export\s+(const|let|var|function|class|async\s+function)\s+([\w$]+)?/;
    const exportDefaultRe = /^\s*export\s+default\s+/;
    for (const line of lines) {
      const side = sideEffectImportRe.exec(line);
      if (side) {
        out.push(`require(${JSON.stringify(side[1])});`);
        continue;
      }
      const imp = importRe.exec(line);
      if (imp) {
        const [, def, named, star, bareDef, spec] = imp;
        const req = `require(${JSON.stringify(spec)})`;
        if (star) {
          out.push(`const ${star} = ${req};`);
        } else {
          const parts: string[] = [];
          if (named && named.trim()) {
            const entries = named
              .split(",")
              .map((n) => n.trim())
              .filter(Boolean)
              .map((n) => {
                const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(n);
                return asMatch ? `${asMatch[1]}: ${asMatch[2]}` : n;
              });
            parts.push(`const { ${entries.join(", ")} } = ${req};`);
          }
          const localDefault = def || bareDef;
          if (localDefault) {
            parts.push(`const ${localDefault} = (${req}).default ?? (${req});`);
          }
          out.push(parts.length ? parts.join("\n") : `void ${req};`);
        }
        continue;
      }
      const starReExport = /^\s*export\s+\*\s+from\s+['"]([^'"]+)['"]\s*;?\s*$/.exec(line);
      if (starReExport) {
        out.push(`Object.assign(exports, require(${JSON.stringify(starReExport[1])}));`);
        continue;
      }
      const namedReExport = /^\s*export\s+\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"]\s*;?\s*$/.exec(
        line,
      );
      if (namedReExport) {
        const req = `require(${JSON.stringify(namedReExport[2])})`;
        const entries = namedReExport[1]
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean);
        const tmp = `__reexport_${Math.abs((entries.join("").length * 2654435761) % 100000)}`;
        out.push(`const ${tmp} = ${req};`);
        for (const entry of entries) {
          const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(entry);
          if (asMatch) {
            out.push(`exports.${asMatch[2]} = ${tmp}.${asMatch[1]};`);
          } else {
            out.push(`exports.${entry} = ${tmp}.${entry};`);
          }
        }
        continue;
      }
      const enamed = exportNamedRe.exec(line);
      if (enamed) {
        for (const n of enamed[1].split(",")) {
          const t = n.trim();
          if (!t) continue;
          const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(t);
          exportAssignments.push(
            asMatch ? `exports.${asMatch[2]} = ${asMatch[1]};` : `exports.${t} = ${t};`,
          );
        }
        continue;
      }
      const edecl = exportDeclRe.exec(line);
      if (edecl) {
        const rest = line.replace(/^\s*export\s+/, "");
        out.push(rest);
        const nameMatch = /^(?:const|let|var|function|class|async\s+function)\s+([\w$]+)/.exec(
          rest,
        );
        if (nameMatch) exportAssignments.push(`exports.${nameMatch[1]} = ${nameMatch[1]};`);
        continue;
      }
      if (exportDefaultRe.test(line)) {
        out.push(line.replace(exportDefaultRe, "exports.default = "));
        continue;
      }
      out.push(line);
    }
    return out.join("\n") + "\n" + exportAssignments.join("\n") + "\n";
  };

  const compileCjsModule = (pathArg: string): unknown => {
    const path = canonicalize(pathArg);
    const cached = moduleCache.get(path);
    if (cached) return cached.exports;
    // JSON modules are data, not wrapped source — Node parses them directly.
    if (path.endsWith(".json")) {
      const json = JSON.parse(vfs.hot.readFileSync(path, "utf8") as string) as unknown;
      moduleCache.set(path, { exports: json });
      return json;
    }
    let source = vfs.hot.readFileSync(path, "utf8") as string;
    const traceSink = (globalThis as { __compilePaths?: string[] }).__compilePaths;
    if (traceSink) traceSink.push(path);
    if (looksLikeEsm(source)) {
      // Dynamic requires of packages whose resolved entry is ESM-shaped (the
      // napi-rs wasm glue class: `astro.wasi-browser.js` uses `import ... from`
      // inside a CJS entry chain). Node never faces this — its createRequire
      // would throw ERR_REQUIRE_ESM — but browser packages depend on the
      // require succeeding, so translate the common static ESM shapes rather
      // than die with "Cannot use import statement outside a module".
      source = esmToCjsSource(source);
    }
    const module = { id: path, filename: path, exports: {} as unknown, loaded: false };
    moduleCache.set(path, module);
    const require = createRequire(path);
    // Node's Module API: every module object carries its own require bound to
    // the module's path — package internals (notably @napi-rs/wasm-runtime's
    // builtins probing) call module.require() directly.
    (module as { require?: unknown }).require = require;
    const wrapperSource = Module.wrapper[0] + source + Module.wrapper[1];
    let fn: (
      exports: unknown,
      require: (specifier: string) => unknown,
      module: { exports: unknown },
      filename: string,
      dirname: string,
    ) => void;
    try {
      // Node evaluates `Module.wrap(source)` as an *expression* whose value is
      // the wrapper function (vm.runInThisContext). `new Function` takes a
      // statement body, so the function expression must be returned, not
      // declared — otherwise the body never runs and the wrapper prefix is
      // silently skipped.
      fn = new Function(`return ${wrapperSource}`)() as typeof fn;
    } catch (err) {
      moduleCache.delete(path);
      if (err instanceof Error && !err.message.includes(path)) {
        err.message = `${err.message} (in dynamic-require compile of ${path})`;
      }
      throw err;
    }
    try {
      fn.call(module.exports, module.exports, require, module, path, dirname(path));
    } catch (err) {
      if (err instanceof Error && !err.message.includes(path)) {
        err.message = `${err.message} (in dynamic-require eval of ${path})`;
      }
      throw err;
    }
    module.loaded = true;
    return module.exports;
  };

  const createRequire = (filenameArg: string) => {
    // Node's `createRequire` takes a *file path or file: URL*. Bundled
    // packages call `createRequire(import.meta.url)`, and the bundler binds
    // `import.meta.url` to a `file://` URL of the module's VFS path (see
    // bundle.ts's import.meta.url rewrite) — so the URL form has to become a
    // plain VFS path before any resolution (relative requires, node_modules
    // ancestor walks) can use it.
    const filename = filenameArg.startsWith("file://")
      ? decodeURIComponent(filenameArg.slice("file://".length))
      : filenameArg;
    const require = (specifier: string): unknown => {
      const bare = stripNodePrefix(specifier);

      if (BUILTIN_MODULE_NAMES.includes(bare) || PLUGGABLE_BUILTIN_NAMES.includes(bare)) {
        // Subpath builtins resolve like the bundler's nodeAliasPlugin: a
        // registry key of their own first ("timers/promises"), then the
        // variant property on the parent shim ("fs/promises" → fs.promises,
        // "path/win32" → path.win32), then — for dns/promises — the parent
        // itself, since our dns shim's methods all return promises already.
        let shim = getShim(bare);
        if (shim === undefined) {
          const slash = bare.indexOf("/");
          if (slash !== -1) {
            const parent = getShim(bare.slice(0, slash)) as Record<string, unknown> | undefined;
            const sub = bare.slice(slash + 1);
            shim = parent?.[sub] ?? (bare === "dns/promises" ? parent : undefined);
          }
        }
        if (shim !== undefined) return shim;

        if (PLUGGABLE_BUILTIN_NAMES.includes(bare)) {
          throw unsupportedError(
            `${bare.toUpperCase()}_BACKEND`,
            `require("${specifier}") has no browser implementation built in. ` +
              `Register a custom backend: createLiveShimRegistry({ ${bare}Backend: yourImpl })`,
          );
        }
        throw unsupportedError(
          "NODE_BUILTIN",
          `require("${specifier}") has no browser shim registered for node builtin "${bare}".`,
        );
      }

      // Native addon (.node)
      if (specifier.endsWith(".node") && (specifier.startsWith(".") || specifier.startsWith("/"))) {
        if (!nativeAddonLoader) {
          throw unsupportedError(
            "NATIVE_ADDON_LOADER",
            `require("${specifier}") is a native addon. Pass nativeAddonLoader to ` +
              `createLiveShimRegistry to handle .node imports.`,
          );
        }
        const resolved = specifier.startsWith("/")
          ? specifier
          : joinPath(dirname(filename), specifier);
        return nativeAddonLoader(resolved, vfs);
      }

      if (specifier.endsWith(".json") && (specifier.startsWith(".") || specifier.startsWith("/"))) {
        const resolved = specifier.startsWith("/")
          ? specifier
          : joinPath(dirname(filename), specifier);
        if (!vfs.hot.existsSync(resolved)) {
          throw new Error(`require("${specifier}") could not find JSON file "${resolved}".`);
        }
        return JSON.parse(vfs.hot.readFileSync(resolved, "utf8") as string);
      }

      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        const resolved = resolveCjsFile(
          specifier.startsWith("/") ? specifier : joinPath(dirname(filename), specifier),
        );
        if (resolved !== undefined) return compileCjsModule(resolved);
        throw new Error(`Cannot find module "${specifier}" (resolved from "${filename}")`);
      }

      // Bare npm specifier: resolve from the VFS's node_modules tree the way
      // Node walks ancestor node_modules dirs from the requiring file, then
      // compile the resolved entry (main → index fallback; ESM entry sources
      // are still compiled as CJS — the wrapper tolerates `export` in the
      // same way Node's loader never sees them here, so only CJS-shaped
      // packages resolve cleanly, which is the common dynamic-require case:
      // vite requires picomatch at runtime behind feature probes).
      const pkgEntry = resolveBarePackageEntry(specifier, filename);
      if (pkgEntry !== undefined) return compileCjsModule(pkgEntry);

      throw unsupportedError(
        "DYNAMIC_REQUIRE",
        `require("${specifier}") is not supported: dynamic require() of npm packages is not available in ` +
          "the browser runtime after bundling. Use a static `import` instead.",
      );
    };

    require.cache = moduleCache as unknown as Record<string, unknown>;
    require.resolve = Object.assign(
      (specifier: string): string => {
        const bare = stripNodePrefix(specifier);
        if (BUILTIN_MODULE_NAMES.includes(bare)) return `node:${bare}`;
        if (specifier.startsWith(".") || specifier.startsWith("/")) {
          return specifier.startsWith("/") ? specifier : joinPath(dirname(filename), specifier);
        }
        // Bare npm specifiers resolve through the same Node-order ancestor
        // walk require() uses — including the package exports map — because
        // toolchain plugins (e.g. @vitejs/plugin-vue resolving
        // `vue/compiler-sfc`) probe dependency presence this way.
        const pkgEntry = resolveBarePackageEntry(specifier, filename);
        if (pkgEntry !== undefined) return canonicalize(pkgEntry);
        throw new Error(`Cannot find module "${specifier}" (resolved from "${filename}")`);
      },
      { paths: (_request: string): string[] | null => null },
    );
    // Node's `require.cache` is keyed by resolved filename; the runtime CJS
    // loader shares one registry per container, so a `delete
    // require.cache[require.resolve(...)]` drops the entry and the next
    // require re-executes the file (test-module-wrapper).
    require.cache = moduleCache as unknown as Record<string, unknown>;
    require.main = undefined;
    require.extensions = {} as Record<string, unknown>;

    return require;
  };

  const isBuiltin = (id: string): boolean =>
    id.startsWith("node:") ||
    BUILTIN_MODULE_NAMES.includes(id) ||
    PLUGGABLE_BUILTIN_NAMES.includes(id);

  /**
   * `node:module.findPackageJSON(specifier[, base])` — Node ≥22. Resolution
   * of bare specifiers is not available post-bundle (same limit as
   * `require()` above), so only `./`/`../`/`/` specifiers are followed: the
   * target path is located, then its nearest ancestor `package.json` is
   * returned. `undefined` means "not found", matching Node's contract.
   */
  const findPackageJSON = (specifier: string, base?: string | URL): string | undefined => {
    if (!specifier.startsWith(".") && !specifier.startsWith("/")) return undefined;
    const basePath =
      base === undefined
        ? "/"
        : base instanceof URL
          ? base.pathname
          : base.startsWith("file://")
            ? new URL(base).pathname
            : base;
    const startDir = specifier.startsWith("/")
      ? dirname(specifier)
      : dirname(joinPath(dirname(basePath), specifier));
    let dir = startDir;
    for (;;) {
      const candidate = joinPath(dir, "package.json");
      if (vfs.hot.existsSync(candidate)) return candidate;
      if (dir === "/") return undefined;
      dir = dirname(dir);
    }
  };

  /**
   * The `Module` constructor itself — vite and other toolchain packages do
   * `import { Module } from "node:module"` for `Module._nodeModulePaths` /
   * `Module.createRequire` / `Module.builtinModules`. Instance state is a
   * plain record; the statics mirror Node's surface. `syncBuiltinESMExports`
   * is a no-op (our builtin shims are not a mutable require-cache), and
   * `register` accepts arguments but cannot spawn a module-customization
   * thread in the browser — it is a documented no-op.
   */
  const Module = function Module(this: Record<string, unknown>, id = "", parent?: unknown): void {
    this.id = id;
    this.path = dirname(id);
    this.exports = {};
    this.parent = parent;
    this.filename = null;
    this.loaded = false;
    this.children = [];
    this.paths = [];
  } as unknown as {
    new (id?: string, parent?: unknown): Record<string, unknown>;
    _cache: Record<string, unknown>;
    _pathCache: Record<string, unknown>;
    _extensions: Record<string, unknown>;
    _preloadModules: unknown[];
    wrapper: string[];
    globalPaths: string[];
    builtinModules: string[];
    createRequire: typeof createRequire;
    findPackageJSON: typeof findPackageJSON;
    isBuiltin: typeof isBuiltin;
    _nodeModulePaths: (from: string) => string[];
    syncBuiltinESMExports: () => void;
    register: (...args: unknown[]) => void;
    flushCompileCache: () => void;
    getCompileCacheDir: () => undefined;
    enableCompileCache: () => undefined;
    wrap: (script: string) => string;
    _compile: () => void;
    runMain: () => void;
    _initPaths: () => void;
    _resolveFilename: (request: string) => string;
    _load: () => void;
    _resolveLookupPaths: () => null;
    _findPath: () => false;
    stripTypeScriptTypes: (code: string) => string;
    constants: Record<string, unknown>;
  };

  Module._cache = Object.create(null);
  Module._pathCache = Object.create(null);
  Module._extensions = Object.create(null);
  Module._preloadModules = [];
  Module.wrapper = [...DEFAULT_WRAPPER];
  Module.globalPaths = [];
  Module.builtinModules = BUILTIN_MODULE_NAMES;
  Module.createRequire = createRequire;
  Module.findPackageJSON = findPackageJSON;
  Module.isBuiltin = isBuiltin;
  Module._nodeModulePaths = (from: string): string[] => {
    const paths: string[] = [];
    let dir = joinPath("/", from);
    for (;;) {
      if (dir !== "/") paths.push(joinPath(dir, "node_modules"));
      if (dir === "/") {
        paths.push("/node_modules");
        return paths;
      }
      dir = dirname(dir);
    }
  };
  Module.syncBuiltinESMExports = () => {};
  Module.register = () => {};
  Module.flushCompileCache = () => {};
  Module.getCompileCacheDir = () => undefined;
  Module.enableCompileCache = () => undefined;
  Module.wrap = (script: string): string => `${Module.wrapper[0]}${script}${Module.wrapper[1]}`;
  Module._compile = () => {};
  Module.runMain = () => {};
  Module._initPaths = () => {};
  Module._resolveFilename = (request: string): string => request;
  Module._load = () => {};
  Module._resolveLookupPaths = () => null;
  Module._findPath = () => false;
  Module.stripTypeScriptTypes = (code: string): string => code;
  Module.constants = Object.create(null);

  const shim = {
    createRequire,
    builtinModules: BUILTIN_MODULE_NAMES,
    isBuiltin,
    findPackageJSON,
    Module,
    /**
     * Compiles a CommonJS file from the VFS with the live `Module.wrapper`.
     * The bundler calls this when a program customized the wrapper before
     * requiring the file (Node compiles every CJS module with
     * `Module.wrap(source)` at require time).
     */
    __compileCjs: compileCjsModule,
    /**
     * True while `Module.wrapper` still is Node's default pair — the
     * bundler uses it to decide between the statically bundled module body
     * and a runtime compile with the program's own wrapper.
     */
    __isDefaultWrapper: (): boolean =>
      Module.wrapper.length === DEFAULT_WRAPPER.length &&
      Module.wrapper.every((part, i) => part === DEFAULT_WRAPPER[i]),
  };

  // Node's `require('module')` IS the Module constructor, so `m.wrapper` and
  // `Module.wrapper` are the same property: mutating the array in place and
  // replacing it wholesale both change what every later require compiles
  // with. The accessor keeps that aliasing without handing out the whole
  // constructor as the module namespace.
  Object.defineProperty(shim, "wrapper", {
    get: () => Module.wrapper,
    set: (value: string[]) => {
      Module.wrapper = value;
    },
    enumerable: true,
    configurable: true,
  });

  return shim;
};

export type ModuleShim = ReturnType<typeof createModuleShim>;
