import type { VfsBus } from "@bolojs/fs";
import type { Plugin } from "@rolldown/browser";
import { buildEsmShUrl } from "@bolojs/pm";
import { NATIVE_ADDON_WASM_VARIANTS } from "./native-addon-resolver.js";

declare global {
  // Set by a host app (see apps/compat-harness/src/main.ts) to load
  // rolldown/browser + oxc-transform as bare specifiers — bundled/served by
  // the host's own dev server from node_modules — instead of from esm.sh.
  // esm.sh-hosted @rolldown/browser panics in real browsers: its WASI worker
  // pool does `new Worker(new URL('./wasi-worker-browser.mjs',
  // import.meta.url))` with no `{ type: 'module' }`, and classic workers can
  // never load a cross-origin script (no CORS override exists), so the CDN's
  // own origin breaks it. Both packages are real (dev)dependencies of this
  // package already; apps that don't ship this bundler to end users (internal
  // QA tools, not size-sensitive) can opt into serving them locally, same-
  // origin, instead of trading correctness for a smaller production bundle.
  // Left unset, apps keep the prior CDN behavior.
  //
  // Per-package flags exist for static-build hosts (e.g. apps/site/demo) that
  // bundle only rolldown/browser same-origin but still want oxc-transform from
  // the CDN. The aggregate `__preferLocalBundler` still drives both for
  // dev-server hosts such as compat-harness.
  var __preferLocalBundler: boolean | undefined;
  var __preferLocalRolldown: boolean | undefined;
  var __preferLocalOxc: boolean | undefined;
  // Same-origin URL where the host serves the `@rolldown/browser` package
  // directory (e.g. `http://localhost:5199/@fs/<abs-path>/dist/index.browser.mjs`).
  // When set, `bundleEntry`'s rolldown-alias plugin rewrites bare `rolldown`
  // (+ subpaths) imports to this URL as an EXTERNAL import, so packages that
  // statically import the native `rolldown` npm package (vite 8.x does, from
  // `dist/node/chunks/node.js`) get the browser build instead of dying at
  // module init with "Cannot find native binding". The URL must be
  // same-origin: the module does `new Worker(new URL('./wasi-worker-browser.mjs',
  // import.meta.url))`, and classic workers cannot load cross-origin scripts —
  // the same constraint documented above for the esm.sh path. Hosts that do
  // not set it keep the esm.sh fallback for unresolved bare imports.
  var __rolldownBrowserUrl: string | undefined;
}

const preferLocalRolldown = () =>
  Boolean(
    globalThis.process?.versions?.node ||
    globalThis.__preferLocalBundler ||
    globalThis.__preferLocalRolldown,
  );
const preferLocalOxc = () =>
  Boolean(
    globalThis.process?.versions?.node ||
    globalThis.__preferLocalBundler ||
    globalThis.__preferLocalOxc,
  );

// rolldown/browser: lazy CDN load with Node.js/local-bundler fallback
let _rolldown: Promise<typeof import("@rolldown/browser")> | undefined;
const getRolldown = () => {
  if (!_rolldown) {
    _rolldown = preferLocalRolldown()
      ? import("@rolldown/browser")
      : // @ts-ignore: runtime CDN URL, not resolvable by TypeScript
        import(/* @vite-ignore */ "https://esm.sh/@rolldown/browser@latest");
  }
  return _rolldown;
};

// oxc-transform: lazy CDN load with Node.js/local-bundler fallback.
//
// ponytail: oxc-transform's package.json has no `exports` field — only old-
// style `main` + `browser`. Vite/rollup need `exports` to rewrite a dynamic
// `import("oxc-transform")` into a chunk URL; without it the bare specifier
// survives the build and the runtime tries to fetch `/oxc-transform`, which
// fails on real origins (no dev-server resolver, no `/oxc-transform` route).
// Static import side-steps the entire class: bundle.ts is a leaf dep and
// oxc-transform/browser.js is a 51-byte re-export of the binding — the heavy
// WASM only loads lazily when `.transform()` is actually called.
import * as _oxcLocal from "oxc-transform";

let _oxc: Promise<typeof import("oxc-transform")> | undefined;
// ponytail: warning is one-shot at first import, no logger dep needed —
// console.warn is greppable and the obs buffer picks it up via main-thread
// window onerror. Promote to logtape when this becomes a hot path.
let _oxcCdnWarned = false;
const warnOxcCdn = (): void => {
  if (_oxcCdnWarned) return;
  _oxcCdnWarned = true;
  if (
    typeof console !== "undefined" &&
    typeof location !== "undefined" &&
    location.hostname !== "localhost" &&
    location.hostname !== "127.0.0.1"
  ) {
    console.warn(
      "[wasm-registry] oxc-transform: using esm.sh CDN. " +
        "Cross-origin Worker construction may fail on deployed origins. " +
        "Set __preferLocalBundler (or __preferLocalOxc) and add noExternal for oxc-transform " +
        "in the consumer's vite.config.",
    );
  }
};
const getOxc = (): Promise<typeof import("oxc-transform")> => {
  if (!_oxc) {
    if (preferLocalOxc()) {
      _oxc = Promise.resolve(_oxcLocal);
    } else {
      warnOxcCdn();
      // @ts-ignore: runtime CDN URL, not resolvable by TypeScript
      _oxc = import(/* @vite-ignore */ "https://esm.sh/oxc-transform@latest");
    }
  }
  return _oxc;
};

/**
 * Drops the cached rolldown/oxc module promises so the next `bundleEntry` /
 * `transformScript` re-enters the lazy-load path. Recovery for a wedged
 * bundler: `@napi-rs/wasm-runtime` can throw `Atomics.wait cannot be called
 * in this context` inside the WASM glue, which leaves the in-flight
 * `rolldown()` promise unsettled forever. A caller-side deadline abandons
 * the hung call; clearing the cache then lets the next call re-import the
 * module (CDN path) or re-drive its lazy init instead of reusing the
 * poisoned instance.
 */
export const resetBundler = (): void => {
  _rolldown = undefined;
  _oxc = undefined;
};

const RESOLVE_EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"];

// Builtins with a browser shim available somewhere in the host realm (either
// stateless, from `node-web-shims`, or host-bound, from `node-runtime-shims`).
// Resolution of the *live* value happens via `getShim` at bundle time — this
// package only knows the builtin's name, not its implementation.
export const NODE_BUILTIN_NAMES = new Set([
  "fs",
  "fs/promises",
  "http",
  "https",
  "net",
  "child_process",
  "path",
  "path/posix",
  "path/win32",
  "buffer",
  "url",
  "crypto",
  "os",
  "events",
  "stream",
  "stream/promises",
  "stream/web",
  "stream/consumers",
  "util",
  "util/types",
  "async_hooks",
  "querystring",
  "worker_threads",
  "wasi",
  "string_decoder",
  "tty",
  "assert",
  "assert/strict",
  "zlib",
  "constants",
  "perf_hooks",
  "timers",
  "timers/promises",
  "punycode",
  "process",
  "module",
  "diagnostics_channel",
  "readline",
  "readline/promises",
  "domain",
  "tls",
  "dgram",
  "cluster",
  "repl",
  "inspector",
  "trace_events",
  "vm",
  "dns",
  "dns/promises",
  "console",
  "v8",
  "http2",
]);

// Subpath builtins that have no dedicated shim object because the parent
// already IS the requested variant — our `dns` shim's methods all return
// promises, so `node:dns/promises` is the `dns` object itself.
const SUBPATH_SELF_ALIASES: Record<string, string> = {
  "dns/promises": "dns",
};

// Export names of the `console` object GLOBALS_BANNER injects — kept in sync
// with the banner literal below so `import console from "node:console"`
// resolves to the same stdout/stderr-routed surface.
const BANNER_CONSOLE_KEYS = [
  "log",
  "info",
  "debug",
  "table",
  "dir",
  "dirxml",
  "warn",
  "error",
  "trace",
  "assert",
  "clear",
  "count",
  "countReset",
  "time",
  "timeEnd",
  "timeLog",
  "group",
  "groupCollapsed",
  "groupEnd",
  "Console",
];

const VALID_JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Maps a JSR specifier to its npm-compatibility mirror name.
 * `jsr:@scope/name` -> `@jsr/scope__name`; `jsr:name` -> `@jsr/name`.
 * Subpaths are preserved relative to the mirror package.
 */
export const mapJsrSpecifier = (specifier: string): string => {
  const inner = specifier.slice("jsr:".length);
  if (inner.startsWith("@")) {
    return `@jsr/${inner.slice(1).replace("/", "__")}`;
  }
  return `@jsr/${inner}`;
};

export interface BundleEntryOptions {
  readonly vfs: VfsBus;
  /** Working directory used to resolve the entry point; defaults to `/`. */
  readonly cwd?: string;
  /**
   * Returns the live shim instance (a plain object of its module exports) for
   * a node builtin name (without the `node:` prefix), or `undefined` if this
   * host realm has no shim for it — the import is then left external with a
   * warning rather than failing the whole bundle.
   */
  readonly getShim?: (builtin: string) => Record<string, unknown> | undefined;
  /**
   * How exports-writing CommonJS is handled. `"native"` (default) passes it
   * through to rolldown's own interop — correct circular semantics within the
   * bundle graph, but the entry's named exports only exist at runtime inside
   * the default-exported module object. `"convert"` rewrites it to ESM with
   * statically declared named exports; required when the output is served as
   * a standalone browser module that consumers import with named imports
   * (browsers have no CJS interop).
   */
  readonly cjsInterop?: "native" | "convert";  /** Mutable usage collector — when present, bundling records runtime-surface
   * usage into it and the result echoes it as `usage`. */
  readonly usage?: MutableUsage;

}

/** Runtime-surface usage observed while bundling one entry — see
 * docs/internal/feature-usage-tracking.md. Everything the bundler decided
 * about this package, recorded once, so regression attribution is a join
 * instead of a guess. */
export interface BundleUsage {
  /** Builtin modules resolved to shims, with the import kind that first hit them. */
  readonly builtins: Record<string, string>;
  /** Modules whose require was deferred to require-time MODULE_NOT_FOUND. */
  readonly deferrals: string[];
  /** Builtins that deferred because no shim is registered. */
  readonly builtinDeferrals: string[];
  /** Conversion counters across the bundle. */
  readonly conversions: {
    cjs: number;
    umd: number;
    bareRequires: number;
  };
}

export type MutableUsage = {
  builtins: Record<string, string>;
  deferrals: string[];
  builtinDeferrals: string[];
  conversions: { cjs: number; umd: number; bareRequires: number };
};

export const createUsage = (): MutableUsage => ({
  builtins: {},
  deferrals: [],
  builtinDeferrals: [],
  conversions: { cjs: 0, umd: 0, bareRequires: 0 },
});

export interface BundleEntryResult {
  readonly code: string;
  readonly warnings: string[];
  /**
   * The bundle's source map (v3), when one could be produced.
   *
   * A bundle runs from a single `blob:` URL, so every stack frame points at
   * the bundle, not at the original module. The map carries the original
   * modules' text in `sourcesContent`, which is what lets a host recover an
   * `assert.ok(...)` call site (Node reads the caller's source file to report
   * the falsy expression) without a filesystem.
   */
  readonly map?: RawBundleSourceMap;
  /** Runtime-surface usage observed during bundling — present when the
   * caller passed a collector via options. */
  readonly usage?: BundleUsage;
}

/** The source-map shape `bundleEntry` returns (a v3 map). */
export interface RawBundleSourceMap {
  readonly version: number;
  readonly sources: string[];
  readonly sourcesContent?: (string | null)[];
  readonly mappings: string;
  readonly names?: string[];
}

/**
 * Rewrites `import.meta.url` occurrences to a literal URL.
 *
 * A blind string replace breaks bundler-injected object literals — vite
 * emits `"import.meta.url": importMetaUrlVarName` (a define map) where the
 * key must stay a string but the value is an identifier. So only replace
 * occurrences that are *not* immediately followed by a `:` (object key
 * position) and not preceded by a quote (already a string key).
 */
/**
 * Scans JS source tracking string/comment/template state and rewrites
 * `import.meta.<key>` occurrences only in real code positions. A regex
 * replace cannot tell `import.meta.url` the expression from the same bytes
 * inside a string literal — webpack's `"new URL with import.meta.url"` was
 * rewritten mid-string, corrupting the literal into a syntax error.
 *
 * Template literal text is opaque, but `${}` holes are code positions and
 * are scanned as such (vite's dist carries import.meta expressions inside
 * template substitutions). Regex literals are not disambiguated from
 * division (that needs a real parser); an `import.meta` match inside a regex
 * literal body is astronomically rare next to the string-literal case this
 * fixes.
 */
const replaceImportMetaOutsideStrings = (
  code: string,
  key: "url" | "dirname" | "filename" | "",
  literal: string,
): string => {
  const needle = key === "" ? "import.meta" : `import.meta.${key}`;
  let out = "";
  let i = 0;
  const n = code.length;
  // State stack: template `${}` holes are code positions, so entering one
  // pushes "code" and the matching `}` pops back to the template. Brace
  // depth inside the hole tracks nested object literals/destructuring.
  type State = "code" | "single" | "double" | "template" | "line" | "block";
  const stack: State[] = ["code"];
  const braceDepth: number[] = [0];
  const top = () => stack[stack.length - 1];
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    const state = top();
    if (state === "single" || state === "double") {
      out += ch;
      if (ch === "\\") {
        if (i + 1 < n) out += code[i + 1];
        i += 2;
        continue;
      }
      if (ch === (state === "single" ? "'" : '"')) stack.pop();
      i++;
      continue;
    }
    if (state === "template") {
      if (ch === "\\") {
        out += ch;
        if (i + 1 < n) out += code[i + 1];
        i += 2;
        continue;
      }
      if (ch === "`") {
        out += ch;
        stack.pop();
        i++;
        continue;
      }
      if (ch === "$" && next === "{") {
        out += ch + next;
        i += 2;
        stack.push("code");
        braceDepth.push(0);
        continue;
      }
      out += ch;
      i++;
      continue;
    }
    if (state === "line") {
      out += ch;
      if (ch === "\n") stack.pop();
      i++;
      continue;
    }
    if (state === "block") {
      out += ch;
      if (ch === "*" && next === "/") {
        out += next;
        i += 2;
        stack.pop();
        continue;
      }
      i++;
      continue;
    }
    // code state
    if (ch === "{") braceDepth[braceDepth.length - 1]++;
    if (ch === "}") {
      if (braceDepth[braceDepth.length - 1] === 0 && stack.length > 1) {
        // closing a template hole
        stack.pop();
        braceDepth.pop();
        out += ch;
        i++;
        continue;
      }
      braceDepth[braceDepth.length - 1] = Math.max(0, braceDepth[braceDepth.length - 1] - 1);
    }
    if (ch === "'") stack.push("single");
    else if (ch === '"') stack.push("double");
    else if (ch === "`") stack.push("template");
    else if (ch === "/" && next === "/") stack.push("line");
    else if (ch === "/" && next === "*") stack.push("block");
    else if (code.startsWith(needle, i)) {
      const before = i === 0 ? "" : code[i - 1];
      const after = code[i + needle.length];
      const isMember = /[\w$.]/.test(before) || after === ".";
      const isObjectKey = /^\s*:/.test(code.slice(i + needle.length));
      if (!isMember && !isObjectKey) {
        out += literal;
        i += needle.length;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
};

const replaceImportMetaUrl = (code: string, url: string): string => {
  return replaceImportMetaOutsideStrings(code, "url", JSON.stringify(url));
};

/**
 * Same targeted replacement for `import.meta.dirname` / `import.meta.filename`
 * (Node 20.11+). Tooling packages read these for adjacent-asset resolution
 * (unplugin's loader paths, native binding probes); left untouched they are
 * `undefined` in the bundle and the first `path.resolve(import.meta.dirname)`
 * throws exactly the way it would in Node — except in Node the value exists.
 */
const replaceImportMetaKey = (code: string, key: "dirname" | "filename", value: string): string => {
  return replaceImportMetaOutsideStrings(code, key, JSON.stringify(value));
};

/**
 * Bare `import.meta` object references (not `import.meta.<prop>` — those are
 * the keyed rewrites above). Packages that receive the object wholesale —
 * meow's `meow({ importMeta: import.meta })` is the canonical shape — would
 * otherwise see the bundle's real blob:/http: URL, and their downstream
 * `fileURLToPath(importMeta.url)` dies with ERR_INVALID_URL_SCHEME (issue
 * #396). Rewrite to a clone whose url is the synthetic file: URL; the clone
 * keeps any other live properties (resolve, …) off the original object.
 */
const replaceBareImportMeta = (code: string, fileUrl: string): string => {
  return replaceImportMetaOutsideStrings(
    code,
    "",
    `Object.assign({}, import.meta, { url: ${JSON.stringify(fileUrl)} })`,
  );
};

const dirname = (path: string): string => {
  const idx = path.lastIndexOf("/");
  return idx <= 0 ? "/" : path.slice(0, idx);
};

const extname = (path: string): string => {
  const dotIdx = path.lastIndexOf(".");
  const slashIdx = path.lastIndexOf("/");
  return dotIdx > slashIdx ? path.slice(dotIdx) : "";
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

const isFile = (vfs: VfsBus, path: string): boolean => {
  try {
    return vfs.hot.statSync(path).isFile();
  } catch {
    return false;
  }
};

// Real Node module resolution follows symlinks before computing a module's
// own `__dirname` (unless run with `--preserve-symlinks`), which is exactly
// what lets pnpm-style virtual stores work: a package resolved through a
// symlink still does its OWN further `node_modules` lookups from its real,
// nested store directory rather than the symlink's flat location. Since our
// own directory walk (`findPackageDir`) is plain string `dirname()`, it must
// see the same real path or it walks back up the symlink's flat ancestry
// instead of the store's nested one — so every resolved id is realpath'd here.
const resolveFile = (vfs: VfsBus, base: string): string | undefined => {
  for (const ext of RESOLVE_EXTENSIONS) {
    const candidate = base + ext;
    if (vfs.hot.existsSync(candidate) && isFile(vfs, candidate)) {
      return vfs.hot.realpathSync(candidate) as string;
    }
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    if (ext === "") continue;
    const candidate = joinPath(base, "index" + ext);
    if (vfs.hot.existsSync(candidate) && isFile(vfs, candidate)) {
      return vfs.hot.realpathSync(candidate) as string;
    }
  }
  return undefined;
};

// Emulates Node's `_nodeModulePaths`: each ancestor directory contributes a
// `node_modules` lookup, except a directory already named `node_modules` —
// Node never doubles the segment (`x/node_modules/node_modules` is not a
// lookup root). Without this, the walk up from a store-layout importer like
// `.bolo/run-jxa@3/node_modules/run-jxa/` skips the sibling layer
// `.bolo/run-jxa@3/node_modules/<dep>` and falls through to a wrong-version
// copy hoisted at the root — issue #390.
const findPackageDir = (vfs: VfsBus, fromDir: string, name: string): string | undefined => {
  let dir = fromDir;
  for (;;) {
    const insideNodeModules = dir.split("/").pop() === "node_modules";
    const candidate = insideNodeModules
      ? joinPath(dir, name)
      : joinPath(dir, "node_modules", name);
    if (vfs.hot.existsSync(candidate)) return candidate;
    if (dir === "/") return undefined;
    dir = dirname(dir);
  }
};

const readPackageJson = (vfs: VfsBus, pkgDir: string): Record<string, unknown> => {
  const pkgJsonPath = joinPath(pkgDir, "package.json");
  if (!vfs.hot.existsSync(pkgJsonPath)) return {};
  return JSON.parse(vfs.hot.readFileSync(pkgJsonPath, "utf8") as string);
};

// Condition priority for `exports`/`imports` resolution. bolo emulates Node,
// which always applies the `node` condition and never the `browser` condition
// — picking `browser` here replaced server-side entries with browser stubs
// (ws's exports map routes `browser` to a throwing one-function stub, which
// is exactly what bundled programs received). `import` precedes `require`
// because this pipeline emits ESM either way and the ESM branch of a dual
// package keeps its live bindings; both precede `default`.
// `browser` is retained as a last resort before default: packages that
// publish ONLY a browser alternative still get it (the pre-existing behavior
// lanes like process-browser swaps depend on), but a package that also ships
// node/import/require branches resolves those first, matching Node semantics.
const CONDITIONS = ["node", "worker", "import", "require", "module", "browser", "default"];
// require() edges order `require` before `import`, matching Node: a dual
// package's branches can differ in export SHAPE, not just module system —
// ws's import branch (wrapper.mjs) exports `WebSocketServer` but no `Server`,
// while its require branch (index.js) assigns `WebSocket.Server =
// WebSocketServer`. engine.io's `require("ws").Server` therefore only works
// through the require branch (issue #359).
const REQUIRE_CONDITIONS = ["node", "worker", "require", "import", "module", "browser", "default"];

// Resolves an `exports`/`imports` target, which per spec can be a string, a
// conditions object (checked in `CONDITIONS` order, recursing into nested
// condition objects), or an array of alternatives tried in order until one
// resolves — `null` anywhere in the chain means "explicitly unavailable".
// `preferRequire` swaps the import/require priority for require()-kind edges.
const resolveExportTarget = (target: unknown, preferRequire = false): string | undefined => {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const candidate of target) {
      const resolved = resolveExportTarget(candidate, preferRequire);
      if (resolved) return resolved;
    }
    return undefined;
  }
  if (target && typeof target === "object") {
    const map = target as Record<string, unknown>;
    const ordering = preferRequire ? REQUIRE_CONDITIONS : CONDITIONS;
    for (const condition of ordering) {
      if (condition in map) {
        const resolved = resolveExportTarget(map[condition], preferRequire);
        if (resolved) return resolved;
      }
    }
  }
  return undefined;
};

// Matches a subpath (e.g. `lib/foo`) against an `exports`/`imports` pattern key
// (e.g. `./lib/*` or `#internal/*.js`, prefix stripped by the caller), returning
// the wildcard capture, or `''` for an exact non-wildcard match, else `undefined`.
const matchSubpathPattern = (pattern: string, subpath: string): string | undefined => {
  const starIdx = pattern.indexOf("*");
  if (starIdx === -1) return pattern === subpath ? "" : undefined;
  const prefix = pattern.slice(0, starIdx);
  const suffix = pattern.slice(starIdx + 1);
  if (subpath.length < prefix.length + suffix.length) return undefined;
  if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) return undefined;
  return subpath.slice(prefix.length, subpath.length - suffix.length);
};

// Finds the best (longest-prefix) match for `subpath` among a map's `./`- or
// `#`-prefixed keys, per the `exports`/`imports` pattern-matching algorithm.
const findBestSubpathMatch = (
  map: Record<string, unknown>,
  keyPrefix: string,
  subpath: string,
): { target: unknown; capture: string } | undefined => {
  const exactKey = `${keyPrefix}${subpath}`;
  if (exactKey in map) return { target: map[exactKey], capture: "" };

  let best: { key: string; capture: string } | undefined;
  for (const key of Object.keys(map)) {
    if (!key.startsWith(keyPrefix)) continue;
    const capture = matchSubpathPattern(key.slice(keyPrefix.length), subpath);
    if (capture !== undefined && (!best || key.length > best.key.length)) best = { key, capture };
  }
  return best ? { target: map[best.key], capture: best.capture } : undefined;
};

const resolveMapSubpath = (
  vfs: VfsBus,
  pkgDir: string,
  map: Record<string, unknown>,
  subpath: string,
  preferRequire = false,
): string | undefined => {
  const match = findBestSubpathMatch(map, "./", subpath);
  if (!match) return undefined;
  const targetPath = resolveExportTarget(match.target, preferRequire)?.replace("*", match.capture);
  if (!targetPath) return undefined;
  return resolveFile(vfs, joinPath(pkgDir, targetPath));
};

/**
 * Resolves a package-internal `#subpath` import (the `imports` field) against
 * the nearest ancestor package.json — these are always resolved relative to
 * the *importing* file's own package, never the package being imported.
 */
const resolvePackageImportsSubpath = (
  vfs: VfsBus,
  importerFile: string,
  specifier: string,
): string | undefined => {
  const owningDir = findOwningPackageDir(vfs, dirname(importerFile));
  if (!owningDir) return undefined;
  const pkgJson = readPackageJson(vfs, owningDir);
  const importsMap = pkgJson.imports as unknown;
  if (!importsMap || typeof importsMap !== "object") return undefined;
  const match = findBestSubpathMatch(
    importsMap as Record<string, unknown>,
    "#",
    specifier.slice(1),
  );
  if (!match) return undefined;
  const targetPath = resolveExportTarget(match.target)?.replace("*", match.capture);
  return targetPath ? resolveFile(vfs, joinPath(owningDir, targetPath)) : undefined;
};

const findOwningPackageDir = (vfs: VfsBus, fromDir: string): string | undefined => {
  let dir = fromDir;
  for (;;) {
    if (vfs.hot.existsSync(joinPath(dir, "package.json"))) return dir;
    if (dir === "/") return undefined;
    dir = dirname(dir);
  }
};

/** Package name portion of a bare specifier (`@scope/name/sub` → `@scope/name`). */
const barePackageName = (specifier: string): string => {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
};

const resolveBarePackage = (
  vfs: VfsBus,
  fromDir: string,
  specifier: string,
  preferRequire = false,
): string | undefined => {
  const isScoped = specifier.startsWith("@");
  const parts = specifier.split("/");
  const name = isScoped ? parts.slice(0, 2).join("/") : parts[0];
  const subpath = (isScoped ? parts.slice(2) : parts.slice(1)).join("/");
  const pkgDir = findPackageDir(vfs, fromDir, name);
  if (!pkgDir) return undefined;

  const pkgJson = readPackageJson(vfs, pkgDir);
  const exportsMap = pkgJson.exports as unknown;

  if (subpath) {
    if (exportsMap && typeof exportsMap === "object" && !Array.isArray(exportsMap)) {
      const resolved = resolveMapSubpath(
        vfs,
        pkgDir,
        exportsMap as Record<string, unknown>,
        subpath,
        preferRequire,
      );
      if (resolved) return resolved;
    }
    return resolveFile(vfs, joinPath(pkgDir, subpath));
  }

  if (exportsMap) {
    const dotExport =
      typeof exportsMap === "string" || Array.isArray(exportsMap)
        ? exportsMap
        : ((exportsMap as Record<string, unknown>)["."] ?? exportsMap);
    const targetPath = resolveExportTarget(dotExport, preferRequire);
    if (targetPath) {
      const resolved = resolveFile(vfs, joinPath(pkgDir, targetPath));
      if (resolved) return resolved;
    }
  }

  // The `browser` field (string or object form) is a bundler-for-browsers
  // convention — Node ignores it entirely, and so does bolo: applying it
  // replaces server-side entries with browser stubs (ws's `browser.js`
  // throws and strips every export).
  const mainField = (pkgJson.module as string) ?? (pkgJson.main as string) ?? "index.js";
  return (
    resolveFile(vfs, joinPath(pkgDir, mainField)) ?? resolveFile(vfs, joinPath(pkgDir, "index"))
  );
};

const TIMER_GLOBALS = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "clearImmediate",
] as const;

// Injected globals are bound to `__bc_*` names, never to the well-known
// identifier itself: the banner is prepended AFTER bundling, so a `var
// Buffer`/`var process` here would be a parse-time redeclare error against
// any bundled module whose top-level `const`/`function`/`class`/`import`
// binding rolldown hoisted into the shared chunk scope (the probe's
// `Uncaught SyntaxError: Identifier 'Buffer' has already been declared`).
// Free references in user code reach these bindings through
// `transform.define` rewrites instead — same mechanism as the timer
// globals below — which only rewrites UNBOUND references, so a module that
// declares its own `Buffer`/`process`/`console` keeps it untouched.
const GLOBALS_BANNER = `
// Intrinsics are captured off globalThis: the banner is raw text prepended
// into the bundle's flat top-level scope, and a bundled module's top-level
// var of the same name (lodash-es literally declares var WeakMap / var
// Promise / var Map / var Symbol in its native-detection modules) hoists
// above EVERYTHING and shadows the global binding — bare new WeakMap()
// here died "WeakMap is not a constructor" (lodash-es lane, issue #324).
// globalThis property access is immune to var hoisting.
var __bc_WeakMap = globalThis.WeakMap;
var __bc_Reflect = globalThis.Reflect;
var __bc_Object = globalThis.Object;
var __bc_Error = globalThis.Error;
var __bc_JSON = globalThis.JSON;
var __bc_String = globalThis.String;
var __bc_Date = globalThis.Date;
var __bc_Function = globalThis.Function;
var __bcGlobals = () => globalThis.__browserContainers;
var __bc_process = __bcGlobals()?.shims?.process;
var __bc_Buffer = __bcGlobals()?.shims?.buffer?.Buffer;
var __bc_global = globalThis;
// Process workers inject handle-tracked timers so only the *program's*
// timers keep the process alive — infrastructure (logging, rpc) uses real
// globals and is invisible to liveness. Main-thread path: real globals.
var __bcTimers = __bcGlobals()?.timers;
var __bc_setTimeout = __bcTimers?.setTimeout ?? globalThis.setTimeout;
var __bc_clearTimeout = __bcTimers?.clearTimeout ?? globalThis.clearTimeout;
var __bc_setInterval = __bcTimers?.setInterval ?? globalThis.setInterval;
var __bc_clearInterval = __bcTimers?.clearInterval ?? globalThis.clearInterval;
// Process workers own a Node-style loop (check phase, ref-counted handles);
// elsewhere fall back to a plain macrotask hop.
var __bc_setImmediate = __bcTimers?.setImmediate ?? ((fn, ...args) => {
  const imm = { cancelled: false, ref() { return imm; }, unref() { return imm; }, hasRef() { return true; } };
  globalThis.setTimeout(() => { if (!imm.cancelled) { fn(...args); __bc_process?.drainTicks?.(); } }, 0);
  return imm;
});
var __bc_clearImmediate = __bcTimers?.clearImmediate ?? ((imm) => { if (imm) imm.cancelled = true; });

// Class-call compat: unenv ships real ES classes for several builtins
// (EventEmitter, EventEmitterAsyncResource, ...), but Node's originals are
// *functions*, and legacy packages (readable-stream, winston, express) still
// subclass them via \`Emitter.call(this)\` — a bare class export throws
// "Class constructor cannot be invoked without 'new'" at that call site.
// The wrapper keeps the class fully constructable (\`new\`, \`extends\`,
// instanceof all preserved: F.prototype === C.prototype and constructed
// instances carry the class prototype) while letting a bare call stamp the
// constructor's own properties onto a foreign \`this\`, exactly like Node's
// function-based constructors do.
var __bc_isClass = (v) => {
  if (typeof v !== 'function') return false;
  try { return /^class[\\s{]/.test(__bc_Function.prototype.toString.call(v)); } catch { return false; }
};
var __bc_callCompatCache = new __bc_WeakMap();
var __bc_callCompat = (C) => {
  // Generated shim code calls this on values that were classes at bundle
  // build time; the live registry can differ (missing key, primitive,
  // already-wrapped function, plain function). Anything that is not a real
  // class must pass through — feeding a non-object/function to the __bc_WeakMap
  // below throws "Invalid value used as weak map key", and wrapping a
  // non-class changes its call semantics.
  if (!__bc_isClass(C)) return C;
  var cached = __bc_callCompatCache.get(C);
  if (cached) return cached;
  var F = function (...args) {
    // new F() / class S extends F: a real instance with S's prototype.
    if (new.target !== undefined) return __bc_Reflect.construct(C, args, new.target);
    // F() with no receiver (or a primitive receiver): behave like new F().
    if (this === undefined || this === null || this === globalThis ||
        (typeof this !== 'object' && typeof this !== 'function')) {
      return __bc_Reflect.construct(C, args);
    }
    // F.call(this): initialize the foreign object like Node's function ctor.
    var inst = __bc_Reflect.construct(C, args);
    for (var k of __bc_Reflect.ownKeys(inst)) {
      var d = __bc_Object.getOwnPropertyDescriptor(inst, k);
      if (d) __bc_Object.defineProperty(this, k, d);
    }
    return this;
  };
  // Cache BEFORE copying statics so a class whose own properties reference
  // back to it (or another wrapped class) cannot recurse.
  __bc_callCompatCache.set(C, F);
  for (var k2 of __bc_Reflect.ownKeys(C)) {
    if (k2 === 'prototype' || k2 === 'length' || k2 === 'name' || k2 === 'arguments' || k2 === 'caller') continue;
    var desc = __bc_Object.getOwnPropertyDescriptor(C, k2);
    if (desc && 'value' in desc) {
      // \`events.EventEmitter === events\`: self-references point at the
      // wrapper so \`require('events').EventEmitter\` stays call-compatible.
      if (desc.value === C) desc = { ...desc, value: F };
      else if (__bc_isClass(desc.value)) desc = { ...desc, value: __bc_callCompat(desc.value) };
    }
    __bc_Object.defineProperty(F, k2, desc);
  }
  __bc_Object.setPrototypeOf(F, C);
  __bc_Object.defineProperty(F, 'prototype', { value: C.prototype, writable: true });
  __bc_Object.defineProperty(F, 'name', { value: C.name, configurable: true });
  return F;
};

// Free \`require\` survives bundling in three places: UMD feature guards that
// take a Node branch (\`typeof require !== 'undefined' ? require('url') : ...
// — sass.dart.js), try/catch optional-dependency probes (native bindings),
// and rolldown's emitted \`__require\` helper for \`require(expr)\` it could not
// resolve statically. Binding on globalThis answers all three — a scoped
// \`var require\` would be a parse-time redeclare against any bundled module
// that declares its own top-level \`const require = createRequire(...)\`.
// Builtin names resolve to the live shim registry; everything else throws
// Node's MODULE_NOT_FOUND so the caller's fallback path runs.
var __bc_selfAliases = ${JSON.stringify(SUBPATH_SELF_ALIASES)};
var __bc_require = (id) => {
  var name = typeof id === 'string' && id.startsWith('node:') ? id.slice(5) : id;
  var shims = __bcGlobals()?.shims;
  if (shims) {
    var v = shims[name];
    if (v === undefined && __bc_selfAliases[name]) v = shims[__bc_selfAliases[name]];
    if (v === undefined) {
      var slash = name.indexOf('/');
      var parent = slash !== -1 ? shims[name.slice(0, slash)] : undefined;
      if (parent && (typeof parent === 'object' || typeof parent === 'function')) {
        v = parent[name.slice(slash + 1)];
      }
    }
    if (v !== undefined) return __bc_isClass(v) ? __bc_callCompat(v) : v;
  }
  var err = new __bc_Error('Cannot find module ' + __bc_JSON.stringify(id));
  err.code = 'MODULE_NOT_FOUND';
  throw err;
};
__bc_require.resolve = (id) => id;
__bc_require.main = undefined;
__bc_require.extensions = {};
__bc_require.cache = {};
// The module shim's createRequire covers what the lookup above cannot:
// subpath builtins its wider table knows (assert/strict, timers/promises),
// relative .json requires, .node loads through nativeAddonLoader — and bare
// npm specifiers, resolved Node-style from an anchor. The anchor is the
// process cwd rather than the bundle's own virtual location: Node resolves
// eval/REPL requires against cwd, and running a script in-container always
// runs with cwd at the project root where node_modules lives. Anchoring at
// '/' (the bundle's synthetic location) probed /node_modules and found
// nothing — every dynamic bare require from the entry scope died.
// The anchor cwd is baked in at bundle time (the bundler receives it from
// the exec layer): runtime detection is unreliable because the process
// shim's cwd is realm-dependent — the bundle may evaluate in a process realm
// whose shim instance still carries the initial '/' even while the exec
// layer runs the script from the project workdir.
var __bc_modRequireInner;
var __bc_modRequire = function (id) {
  if (!__bc_modRequireInner) {
    var createRequire = __bcGlobals()?.shims?.module?.createRequire;
    if (typeof createRequire !== 'function') throw new __bc_Error('Cannot find module ' + __bc_JSON.stringify(id));
    __bc_modRequireInner = createRequire(__BC_REQUIRE_CWD__ + '/.require-anchor.js');
  }
  return __bc_modRequireInner(id);
};
if (typeof __bc_modRequire === 'function') {
  var __bc_baseRequire = __bc_require;
  __bc_require = (id) => {
    try {
      return __bc_baseRequire(id);
    } catch (e) {
      if (e && e.code === 'MODULE_NOT_FOUND') {
        try { return __bc_modRequire(id); } catch (_) { /* fall through */ }
      }
      throw e;
    }
  };
  __bc_require.resolve = __bc_baseRequire.resolve;
  __bc_require.main = __bc_baseRequire.main;
  __bc_require.extensions = __bc_baseRequire.extensions;
  __bc_require.cache = __bc_baseRequire.cache;
}
if (typeof globalThis.require !== 'function') globalThis.require = __bc_require;

// CommonJS-namespace pick for cjsToEsm-converted files. __toESM (rolldown >=1.3)
// drops the namespace's "module.exports" getter, so the raw mo-default-ns chain
// lands on ns.default -- the CLASS for exports.default = Class modules -- and
// the consumer's .default read becomes undefined ("Class extends value
// undefined"). An __esModule namespace IS the module.exports view (its .default
// getter still exposes the exports value), so return it untouched; a plain
// namespace keeps the old chain.
var __bc_cjsNs = (ns) => ns["module.exports"] ?? (ns.__esModule ? ns : ns.default ?? ns);
var __bcFormat = (args) => args.map((a) => {
  if (typeof a === 'string') return a;
  if (a instanceof __bc_Error) return a.stack || __bc_String(a);
  if (typeof a === 'object' && a !== null) { try { return __bc_JSON.stringify(a); } catch { return __bc_String(a); } }
  return __bc_String(a);
}).join(' ');
var __bcWrite = (stream, args) => __bcGlobals()?.shims?.process?.[stream]?.write(__bcFormat(args) + '\\n');
// Minimal node:console.Console — stdout/stderr args are accepted (a real
// Writable, or anything with .write) so new Console(stream) mirrors Node;
// the no-arg default routes through the process shim like global console.
var __bc_Console = class {
  constructor(stdout, stderr) {
    this._stdout = stdout;
    this._stderr = stderr ?? stdout;
    this._counts = __bc_Object.create(null);
    this._times = __bc_Object.create(null);
    this._indent = 0;
    // Node's console methods are bound to the instance: extracting one
    // (const log = console.log; log('x')) works there. Prototype methods
    // would lose their receiver when a package extracts one at module scope
    // (argon2-wasm does exactly that with console.error), and the extracted
    // call would die with "Cannot read properties of undefined (reading
    // '_write')".
    for (var k of __bc_Object.getOwnPropertyNames(__bc_Console.prototype)) {
      if (k === 'constructor') continue;
      var m = this[k];
      if (typeof m === 'function') {
        var bound = m.bind(this);
        // bind renames the function to "bound log"; node keeps the method
        // name ("log"), and test-console-methods asserts exactly that.
        try { __bc_Object.defineProperty(bound, 'name', { value: k, configurable: true }); } catch (_) {}
        this[k] = bound;
      }
    }
  }
  _write(stream, args) {
    var sink = stream === 'stderr' ? this._stderr : this._stdout;
    var line = '  '.repeat(this._indent) + __bcFormat(args);
    if (sink && typeof sink.write === 'function') sink.write(line + '\\n');
    else __bcGlobals()?.shims?.process?.[stream]?.write(line + '\\n');
  }
  log(...args) { this._write('stdout', args); }
  info(...args) { this._write('stdout', args); }
  debug(...args) { this._write('stdout', args); }
  table(...args) { this._write('stdout', args); }
  dir(obj) { this._write('stdout', [obj]); }
  dirxml(obj) { this._write('stdout', [obj]); }
  warn(...args) { this._write('stderr', args); }
  error(...args) { this._write('stderr', args); }
  trace(...args) { this._write('stderr', ['Trace:', ...args]); }
  assert(cond, ...args) { if (!cond) this._write('stderr', ['Assertion failed' + (args.length ? ':' : ''), ...args]); }
  // Node's Console.prototype.clear only emits when the stdout stream is a
  // TTY and TERM isn't 'dumb'; it writes cursorTo(0,0) then clearScreenDown
  // as two separate stream.write calls (test-console-clear patches
  // process.stdout.write/isTTY and expects exactly '\x1b[1;1H\x1b[0J').
  clear() {
    var proc = __bcGlobals()?.shims?.process;
    var stdout = this._stdout ?? proc?.stdout;
    if (stdout && stdout.isTTY && proc?.env?.TERM !== 'dumb') {
      if (typeof stdout.write === 'function') {
        stdout.write('\\x1b[1;1H');
        stdout.write('\\x1b[0J');
      }
    }
  }
  count(label = 'default') {
    // Implicit string coercion throws TypeError for Symbol labels, matching
    // node:console (test-console-count).
    label = '' + label;
    var n = (this._counts[label] = (this._counts[label] ?? 0) + 1);
    this._write('stdout', [label + ': ' + n]);
  }
  countReset(label = 'default') { label = '' + label; delete this._counts[label]; }
  time(label = 'default') { this._times[label] = globalThis.performance?.now?.() ?? __bc_Date.now(); }
  timeEnd(label = 'default') {
    var start = this._times[label];
    if (start === undefined) { this._write('stderr', ['Warning: No such label \\'' + label + '\\' for console.timeEnd()']); return; }
    delete this._times[label];
    var ms = (globalThis.performance?.now?.() ?? __bc_Date.now()) - start;
    this._write('stdout', [label + ': ' + ms.toFixed(3) + 'ms']);
  }
  timeLog(label = 'default', ...args) {
    var start = this._times[label];
    if (start === undefined) { this._write('stderr', ['Warning: No such label \\'' + label + '\\' for console.timeLog()']); return; }
    var ms = (globalThis.performance?.now?.() ?? __bc_Date.now()) - start;
    this._write('stdout', [label + ': ' + ms.toFixed(3) + 'ms', ...args]);
  }
  group(...args) { if (args.length) this._write('stdout', args); this._indent++; }
  groupCollapsed(...args) { this._indent++; if (args.length) this._write('stdout', args); }
  groupEnd() { if (this._indent > 0) this._indent--; }
};
var __bc_console = new __bc_Console();
__bc_console.Console = __bc_Console;
`.trim();

// Emits a `const <name>=<literal>;` prelude declaration for a CJS implicit
// global only when the module actually references it and doesn't declare its
// own — unconditional injection collides with dist files that compute the
// binding themselves (jest does `const __dirname = dirname(fileURLToPath(
// import.meta.url))`, and a second `const` in the same module scope is a
// parse-time redeclare error).
const implicitGlobalDecl = (name: string, literal: string, contents: string): string => {
  const declared =
    new RegExp(`\\b(?:const|let|var|function|class)\\s+${name}\\b`).test(contents) ||
    new RegExp(`\\b(?:const|let|var)\\s*\\{[^}\\n]*\\b${name}\\b`).test(contents) ||
    new RegExp(`\\bimport\\b[^;\\n]*\\b${name}\\b`).test(contents);
  if (declared || !new RegExp(`\\b${name}\\b`).test(contents)) return "";
  return `const ${name}=${literal};`;
};

// Virtual-id prefix for ESM modules that have named exports but no
// `export default` — see load() below.
const NS_DEFAULT_PREFIX = "bolo-ns-default:";

// Virtual-id prefix for a module that does not exist in the VFS but was
// require()/dynamic-import()'d from inside node_modules — see resolveId().
// The emitted module throws Node's MODULE_NOT_FOUND at require time, which
// is what optional-dependency probes (native bindings, platform packages)
// expect to catch.
const MISSING_MODULE_PREFIX = "bolo-missing-module:";

// unenv ships real ES classes for several builtins (EventEmitter,
// EventEmitterAsyncResource, ...). Node's originals are functions that
// legacy packages still invoke as `Ctor.call(this)` for old-style
// subclassing — a bare class export breaks them at the call site, which
// only a function-shaped wrapper can fix. The banner emits the runtime
// half (`__bc_callCompat`); this is the build-time detector that decides
// which shim values need it.
const isClassValue = (value: unknown): boolean => {
  if (typeof value !== "function") return false;
  try {
    return /^class[\s{]/.test(Function.prototype.toString.call(value));
  } catch {
    return false;
  }
};

// An empty module for native addon binaries (.node files, NUL-byte
// payloads). Loader chains like rollup's requireWithFriendlyError and the
// napi-rs binding probes destructure the require() result and degrade to a
// fallback — an empty object gets them there, where a binary PARSE_ERROR
// would kill the whole bundle.
const NATIVE_STUB = {
  code: "export default {};",
  map: null,
  moduleType: "js" as const,
  moduleSideEffects: "no-treeshake" as const,
};

// `export default`, `export {x as default}`, and `export {default} from` all
// provide a default export; `export *` never does.
const HAS_DEFAULT_EXPORT = /\bexport\s+default\b|\bexport\s*\{[^}]*\bdefault\b/;

// CommonJS markers — `require(...)`, `module.exports`, `exports.foo`, or a
// top-level `return`. A `.js` file carrying any of these is CommonJS, not
// ESM, even when it also has an `import`/`export` statement somewhere (a
// mixed file is still CJS in Node's resolution: the nearest package.json
// `type` decides, and `type: commonjs` is the default).
const LOOKS_CJS = /\brequire\s*\(|\bmodule\s*\.\s*exports\b|\bexports\s*\.\s*\w/;

// A file that WRITES its exports (`module.exports = ...`, `exports.x = ...`,
// `module.exports.x = ...`) is unambiguously CommonJS, and rolldown >=1.3
// detects and wraps it natively: lazy per-module init functions with
// Node-exact circular semantics (partial exports mid-cycle) and correct
// object-literal named-export detection. Routing those files through the
// cjsToEsm conversion instead would lose both — the conversion's static
// import linking cannot represent circular requires at all (`__bc_cjsNs`
// receiving undefined in semver's internal cycle).
const HAS_EXPORTS_WRITE =
  /\bmodule\s*\.\s*exports\s*(?:\.|\[|=)|\bexports\s*\.\s*[A-Za-z_$][\w$]*\s*=/;

// `require("./x")` — the specifier is relative, so it names a sibling file.
const CJS_REQUIRE_CALL = /\brequire\s*\(\s*(['"])(\.[^'"\n]*)\1\s*\)/g;

// Static ESM statements only — a dynamic `import()` call or `import.meta`
// inside a script-style file must not disqualify the esbuild-wrapper path.
const HAS_ESM_STATEMENT = /^\s*(?:import\s*\.\s*meta|import(?!\s*\()[\s{'"*]|export[\s{'"*.])/m;

// String literals carry false CJS markers: the import specifier in
// `import ... from "./exports.js"` matches the `exports\.\w` alternative of
// LOOKS_CJS, misclassifying a pure-ESM file as CommonJS — mocha's
// interfaces/index.js hits exactly this via `./exports.js`, and the
// conversion gate then mangles it (require(esm) of the module binds an
// empty synthetic module record: zero keys). Heuristic tests must run on
// code with strings and comments blanked out. Template-literal stripping is
// approximate (nested `${}` is not parsed), which is acceptable for a
// heuristic: real CJS markers live in code positions, not strings.
const stripStringsAndComments = (code: string): string =>
  code
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/gs, "``")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

// esbuild's dual-format CJS wrapper — `var api = {}; ((module) => { ... })
// ({ get exports() { return api; }, set exports(v) { api = v; if (typeof
// module !== "undefined" && module.exports) module.exports = v; } })` — used
// by typescript.js and other esbuild-bundled packages. The only
// `module.exports` writes are param-shadowed, so rolldown sees a script with
// zero exports and `import ts from "typescript"` yields undefined. The api
// var is exactly the surface Node's require() produces; re-exporting it as
// the default restores the interop shapes consumers rely on.
const ESBUILD_WRAPPER_IIFE = /\(\s*module\s*\)\s*=>/;
const ESBUILD_WRAPPER_SETTER = /set\s+exports\s*\(/;
const ESBUILD_WRAPPER_GETTER = /get\s+exports\s*\(\s*\)\s*\{\s*return\s+([A-Za-z_$][\w$]*)/;

const esbuildWrapperDefaultExport = (contents: string): string => {
  if (HAS_ESM_STATEMENT.test(contents)) return "";
  if (!contents.includes("module.exports")) return "";
  if (!ESBUILD_WRAPPER_IIFE.test(contents) || !ESBUILD_WRAPPER_SETTER.test(contents)) return "";
  const name = ESBUILD_WRAPPER_GETTER.exec(contents)?.[1];
  if (!name || !new RegExp(`\\bvar\\s+${name}\\b`).test(contents)) return "";
  return `\nexport default ${name};`;
};

// Bundler convention (vite/webpack/esm.sh): `import x from "pkg"` on a module
// with only named exports yields the namespace object, matching what Node's
// CJS interop does for require()-shaped packages. Without it, `import yaml
// from "js-yaml"` is a build-time MISSING_EXPORT (js-yaml's .mjs, h3, mkdirp,
// sass all ship named-only entries). Only applied to real ESM — a CJS file
// already gets `default = module.exports` from rolldown's commonjs wrapper.

/**
 * Converts a CommonJS source file to an ES module so the bundler can treat
 * it as one:
 *
 * - every relative `require("./x")` becomes a static `import * as __cjsN
 *   from "./x.js"` (the bundler resolves those statically — a bare
 *   `require()` would stay unresolved at build time),
 * - `module` and `exports` become locals over one shared object, and the
 *   final value of that object is the module's default export.
 *
 * The conversion is deliberately conservative: a file whose `require()`
 * targets a *bare* specifier (an npm package) is left alone — the bundler
 * cannot statically resolve a dynamic require, and rewriting it would
 * silently drop the dependency. Such files keep Node's own semantics
 * through the runtime `require` shim instead.
 *
 * Returns `undefined` when the file cannot be converted safely.
 */

/**
 * Extracts the depth-1 keys of an object literal assigned wholesale to
 * `module.exports` (`module.exports = { a, b: fn, "c": x }` — the dominant
 * CJS export shape; property-expr, semver internals, most small utils).
 * The `exports.x =` regex misses them entirely, so `import { a }` fails
 * rolldown's static analysis with MISSING_EXPORT even though Node's
 * cjs-module-lexer detects the same keys.
 *
 * A small depth-tracking scan: strings, template literals and line/block
 * comments are skipped so braces/commas inside them do not corrupt the
 * depth count. Only keys at exactly depth 1 count; spread elements and
 * computed keys are skipped (they cannot be named statically, matching
 * cjs-module-lexer). Shorthand methods (`foo() {}`) are exported too.
 */
const extractObjectLiteralKeys = (source: string, literalStart: number) => {
  const keys = [];
  let i = literalStart;
  let depth = 0;
  const n = source.length;
  // At depth 1: after `{` or `,` we expect a key (expectKey); after the
  // key's colon we are in a value until the next depth-1 comma.
  let expectKey = false;
  const isIdStart = (c: number) =>
    (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
  const isIdChar = (c: number) => isIdStart(c) || (c >= 48 && c <= 57);
  while (i < n) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      const strStart = i;
      i++;
      while (i < n && source[i] !== quote) {
        if (source[i] === "\\") i++;
        i++;
      }
      if (depth === 1 && expectKey) {
        let j = i + 1;
        while (j < n && /\s/.test(source[j])) j++;
        if (source[j] === ":") {
          keys.push(source.slice(strStart + 1, i));
          expectKey = false;
        }
      }
      i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      if (depth === 0 && ch === "{") expectKey = true;
      depth++;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      depth--;
      if (depth === 0) return keys;
      i++;
      continue;
    }
    if (depth === 1 && expectKey) {
      const cc = source.charCodeAt(i);
      if (isIdStart(cc)) {
        let j = i;
        while (j < n && isIdChar(source.charCodeAt(j))) j++;
        const word = source.slice(i, j);
        let k = j;
        while (k < n && /\s/.test(source[k])) k++;
        const next = source[k];
        if (next === ":") {
          keys.push(word);
          expectKey = false;
          i = k;
          continue;
        }
        if (next === "," || next === "}") {
          // shorthand property — the word is the key, and the value ends here.
          keys.push(word);
          i = k;
          continue; // keep expectKey: the comma re-enters key position
        }
        // method shorthand (`foo() {}`) or computed — capture as export too:
        // cjs-module-lexer reports shorthand methods as named exports.
        if (next === "(") {
          keys.push(word);
          expectKey = false;
          i = k;
          continue;
        }
        i = j;
        continue;
      }
    }
    if (depth === 1 && ch === ",") expectKey = true;
    i++;
  }
  return keys;
};

const cjsToEsm = (
  source: string,
  id: string,
  resolveRelative: (spec: string) => string | undefined,
): string | undefined => {
  let counter = 0;
  const imports: string[] = [];
  // `require("./x")` → unwrapped namespace of the converted target. The target
  // is converted to ESM by this same path (its `default` is `module.exports`),
  // and rolldown lowers a namespace import of a CJS-shaped module to
  // `__toESM(require_helper())` — a namespace whose `"module.exports"` getter
  // is DROPPED by `__toESM`'s copy (rolldown ≥1.3; 1.1 emitted the helper call
  // directly, where the getter survived). Picking through
  // `ns["module.exports"] ?? ns.default ?? ns` then lands on `ns.default` —
  // which for an `exports.default = Class` module is the CLASS, not the
  // exports object the CJS consumer needs (`provider_1.default` → undefined,
  // "Class extends value undefined" in globby/fast-glob).
  // The `__bc_cjsNs` helper restores Node semantics: a `__esModule` namespace
  // stays the namespace (its `.default` getter still exposes the exports
  // value to plain `x.default` reads); a plain namespace keeps the old
  // `mo ?? default ?? ns` chain.
  const body = source.replace(CJS_REQUIRE_CALL, (_match, quote: string, spec: string) => {
    // Bare specifiers resolve too: a literal `require('@scope/pkg')` is as
    // statically analyzable as a relative one, and leaving it as a runtime
    // require means the module never enters the bundle graph — the runtime
    // require shim cannot load modules the bundler never saw, which broke the
    // entire napi-loader class (try/catch multi-candidate binding probing in
    // astro's compiler-binding, satteri, rolldown). Unresolvable bare
    // specifiers (optional deps genuinely absent) still fall through to the
    // runtime require, preserving the honest MODULE_NOT_FOUND.
    const resolved = resolveRelative(spec);
    if (!resolved) return _match;
    const name = `__cjs${counter++}`;
    imports.push(`import * as ${name} from ${quote}${resolved}${quote};`);
    return `__bc_cjsNs(${name})`;
  });
  // A bare `require("pkg")` survived the rewrite — the file needs Node's
  // runtime require, which the bundler cannot express statically.
  if (/\brequire\s*\(/.test(body)) return undefined;
  // Named CJS exports (`exports.parse = ...`) are re-exported so a static
  // `import { parse } from 'pkg'` — which an ESM entry of a dual package
  // emits (@rollup/wasm-node's node-entry.js imports four names from
  // native.js) — binds to the same live value as the default. A getter keeps
  // late assignments visible; `as any`-style names (invalid identifiers,
  // "module.exports") go through the string form.
  const named = [...body.matchAll(/\bexports\s*\.\s*([A-Za-z_$][\w$]*)\s*=/g)]
    .map((m) => m[1])
    .filter((n, i, a) => a.indexOf(n) === i && n !== "default");
  // UMD factory exports: the classic wrapper binds the real exports object
  // to the factory's first parameter (`"object"==typeof exports && ...t(exports)`),
  // so assignments inside appear as `PARAM.NAME =` with PARAM unknown to the
  // scans above (svelte/compiler, a dominant UMD shape, was MISSING_EXPORT for
  // every named import). cjs-module-lexer solves this with the same regex
  // class: find the callee invoked with `exports`, recover the factory's
  // first parameter name, then scan `PARAM.NAME =` assignments.
  if (
    /"object"\s*==\s*typeof exports/.test(body) ||
    /typeof exports\s*==={0,2}\s*"object"/.test(body)
  ) {
    for (const callSite of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(\s*exports\s*\)/g)) {
      const callee = callSite[1];
      if (callee === "require" || callee === "module") continue;
      const defPattern = new RegExp(
        "(?:function\\s+" +
          callee +
          "|" +
          callee +
          "\\s*=\\s*function|[,!;(){}]\\s*function)\\s*\\(\\s*([A-Za-z_$][\\w$]*)",
      );
      const def = defPattern.exec(body);
      const param = def?.[1];
      if (!param) continue;
      const assignPattern = new RegExp("\\b" + param + "\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*=", "g");
      for (const assignment of body.matchAll(assignPattern)) {
        const key = assignment[1];
        if (key !== "default" && !named.includes(key)) named.push(key);
      }
    }
  }

  // `module.exports = { ... }` wholesale object-literal assignment — the
  // dominant small-util CJS shape the `exports.x =` scan cannot see
  // (property-expr: `import { getter }` died with MISSING_EXPORT).
  for (const assign of body.matchAll(/\bmodule\s*\.\s*exports\s*=\s*\{/g)) {
    const braceIndex = assign.index! + assign[0].length - 1;
    for (const key of extractObjectLiteralKeys(body, braceIndex)) {
      if (/^[A-Za-z_$][\w$]*$/.test(key) && key !== "default" && !named.includes(key)) {
        named.push(key);
      }
    }
  }
  return [
    ...imports,
    // `var` (not `const`): CommonJS files reassign `exports` directly
    // (`exports = module.exports = { ... }` — semver's internal/re.js), and
    // `var` also hoists past any top-level use that precedes the binding.
    "var module = { exports: {} };",
    "var exports = module.exports;",
    body,
    "var __cjsExports = module.exports;",
    "export default __cjsExports;",
    ...named.map(
      (n) =>
        // A prefixed local avoids colliding with a same-named local in the
        // CJS body (`var ALGORITHMS = ...` in jws) — the export name itself
        // stays the CJS name.
        `const __cjsNamed_${n} = __cjsExports[${JSON.stringify(n)}];\nexport { __cjsNamed_${n} as ${n} };`,
    ),
    // Rolldown's `__toCommonJS` interop helper unwraps a namespace through
    // its `"module.exports"` key when present (the CJS convention esbuild
    // and rolldown both honour). Without it, a CommonJS importer of this
    // module receives `{ default: fn, __esModule: true }` instead of Node's
    // `require()` value — `hasFlag is not a function` in winston's
    // @colors/colors. The string export name is legal ES2022.
    'export { __cjsExports as "module.exports" };',
  ].join("\n");
};

/**
 * Memoizes the read-only `hot` calls bundling relies on for the duration of
 * one `bundleEntry`. Every resolveId costs O(specifiers x ancestors)
 * existsSync/statSync probes — package-dir walks, browser-field ancestor
 * lookups, extension guesses, index fallbacks — and on wide dependency
 * graphs (micromark pulls ~40 packages) the repeated synchronous VFS
 * round-trips dominate the budget: each probe is a same-thread OPFS/sync
 * call whose cost is small individually but multiplies into tens of
 * thousands of invocations. Nothing writes to the VFS mid-build, so
 * per-path results are stable for the whole call.
 */
const memoizeVfsHot = (vfs: VfsBus): VfsBus => {
  const cacheable = new Set([
    "existsSync",
    "statSync",
    "lstatSync",
    "realpathSync",
    "readFileSync",
    "readdirSync",
  ]);
  const caches = new Map<string, Map<string, unknown>>(
    [...cacheable].map((name) => [name, new Map()]),
  );
  const hot = new Proxy(vfs.hot, {
    get(target, prop, _receiver) {
      const value = Reflect.get(target, prop);
      if (typeof prop !== "string" || !cacheable.has(prop) || typeof value !== "function") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      const cache = caches.get(prop)!;
      const fn = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        const key = args.map((a) => String(a)).join("\0");
        if (cache.has(key)) return cache.get(key);
        const result = fn.apply(target, args);
        cache.set(key, result);
        return result;
      };
    },
  });
  // The bundler's plugin layer only ever touches `vfs.hot` — a facade is
  // enough, and avoids spreading a class instance (which drops prototype
  // methods a future caller might need).
  return { hot } as VfsBus;
};

const vfsPlugin = (
  vfs: VfsBus,
  warnings?: string[],
  cjsInterop?: "native" | "convert",
  onActivity?: () => void,
  getShim?: (builtin: string) => Record<string, unknown> | undefined,
  usage?: MutableUsage,
): Plugin => ({
  name: "bolo-vfs",
  async resolveId(id, importer, options) {
    onActivity?.();
    const importerDir = importer ? dirname(importer) : "/";

    // Namespace pollution fix: synthesizing a default export for pure-ESM
    // targets corrupts namespace enumeration — `Object.keys(ns)` picks up the
    // spurious `default` key (real ESM namespaces never have one unless the
    // module exports it), which broke property-information's
    // `Object.keys(types)` bitmask iteration and with it the whole
    // unified/hast/mdx ecosystem. Webpack/rolldown only synthesize default
    // interop for CJS modules, and converted CJS already carries a real
    // default — so pure-ESM files are resolved unwrapped, matching Node.
    const finish = (resolved: string | undefined | null) => resolved ?? null;

    if (id.startsWith("#") && importer) {
      const resolved = resolvePackageImportsSubpath(vfs, importer, id);
      if (resolved) return finish(resolved);
    }

    const remap = undefined as string | false | undefined;
    if (remap === false) return `bolo-empty-stub:${id}`;
    const path = typeof remap === "string" ? remap : id;

    const isRelative = path.startsWith(".") || path.startsWith("/");
    const resolved = isRelative
      ? resolveFile(vfs, path.startsWith("/") ? path : joinPath(importerDir, path))
      : resolveBarePackage(vfs, importerDir, path, options?.kind === "require-call");

    if (!resolved && importer?.includes("/node_modules/")) {
      const kind = options?.kind;
      // Node builtins (`require('node:fs')`, `require('events')`) are not
      // "missing modules" — vfsPlugin returns null for them so the
      // nodeAliasPlugin behind it can bind the live shim.
      const builtinName = id.startsWith("node:") ? id.slice(5) : id;
      const isBuiltin = NODE_BUILTIN_NAMES.has(builtinName);
      // Builtins with no registered shim (node:wasi, node:sqlite, …) get the
      // same deferral as missing modules: the optional-dependency require
      // pattern depends on require throwing a catchable MODULE_NOT_FOUND,
      // and a build-time failure would kill the bundle before the fallback
      // branch runs — exactly the native-addon case below.
      const shimMissing = isBuiltin && !getShim?.(builtinName);
      if (shimMissing && (options?.kind === "require-call" || options?.kind === "dynamic-import")) {
        usage?.builtinDeferrals.push(builtinName);
      }
      if ((!isBuiltin || shimMissing) && (kind === "require-call" || kind === "dynamic-import")) {
        // Packages routinely require() optional modules — native addon
        // paths (./build/Release/*.node), platform bindings
        // (@rollup/rollup-linux-*, @parcel/watcher-*), optional peers —
        // behind try/catch. A build-time failure would kill the bundle
        // before the fallback branch runs, so defer to a module that throws
        // Node's own "Cannot find module" when the require executes. This
        // covers relative specifiers too: `require('./missing.node')` hits
        // the same MODULE_NOT_FOUND path in Node. A *bare* specifier whose
        // package IS installed but whose exports shape we cannot follow
        // still falls through to the esm.sh fallback below.
        const notInstalled = isRelative || !findPackageDir(vfs, importerDir, barePackageName(path));
        if (notInstalled) {
          warnings?.push(
            `"${id}" required by "${importer}" is not installed — deferring to a require-time MODULE_NOT_FOUND`,
          );
          usage?.deferrals.push(id);
          return `${MISSING_MODULE_PREFIX}${id}`;
        }
      }
    }
    if (!resolved && isRelative) {
      throw new Error(`Cannot resolve module "${id}" from "${importer || "<entry>"}"`);
    }
    return finish(resolved);
  },
  async load(id) {
    onActivity?.();
    if (id.startsWith("bolo-empty-stub:")) {
      return { code: "export default {};", map: null };
    }
    if (id.startsWith(MISSING_MODULE_PREFIX)) {
      const spec = id.slice(MISSING_MODULE_PREFIX.length);
      return {
        code:
          `const err = new Error(${JSON.stringify(`Cannot find module '${spec}'`)});\n` +
          `err.code = "MODULE_NOT_FOUND";\nthrow err;`,
        map: null,
        moduleSideEffects: "no-treeshake",
      };
    }
    if (id.startsWith(NS_DEFAULT_PREFIX)) {
      // `export *` never re-exports a default, so the synthesized default is
      // the module namespace itself — the bundler-convention interop value.
      const target = JSON.stringify(id.slice(NS_DEFAULT_PREFIX.length));
      return {
        code: `import * as __ns from ${target};\nexport * from ${target};\nexport default __ns;`,
        map: null,
      };
    }
    // Only handle VFS paths; let other plugins (e.g. node-shim) handle their own virtual schemes.
    if (!id.startsWith("/")) return null;
    const ext = extname(id);
    // Native addon binaries cannot run in the browser — return the empty
    // module BEFORE reading the file as utf8 (a multi-MB .node blob as a
    // string is waste) so loader chains degrade instead of dying on a
    // binary PARSE_ERROR.
    if (ext === ".node") {
      warnings?.push(`"${id}" is a native addon — stubbed as an empty module (no browser build)`);
      return { ...NATIVE_STUB };
    }
    let contents = vfs.hot.readFileSync(id, "utf8") as string;
    if (contents.includes("\0")) {
      // NUL bytes are valid inside JS string/template literals (vue-router's
      // chunks embed `\0`-prefixed virtual-module matchers as raw NULs), but
      // the wasm string boundary truncates at them. Escaping to the two-char
      // `\0` sequence is semantics-preserving in every position where raw
      // NUL can appear in valid JS. Genuine binary content in a non-JS file
      // still stubs empty — that heuristic was only ever meant for binary
      // payloads misread as utf8, not for parseable source.
      if (/\.(m?js|cjs|ts|tsx|jsx|mts|cts)$/.test(ext)) {
        contents = contents.split("\0").join("\\0");
      } else {
        warnings?.push(`"${id}" is binary content — stubbed as an empty module (no browser build)`);
        return { ...NATIVE_STUB };
      }
    }
    const resolveDir = dirname(id);
    if (ext === ".json") {
      try {
        JSON.parse(contents);
        // Valid JSON goes to rolldown's native JSON module handling — feeding
        // it a pre-wrapped `export default` makes its serde_json parser fail
        // with "expected value at line 1 column 1" on every .json import
        // (express, body-parser, koa, ajv, ...).
        return { code: contents, map: null, moduleType: "json", moduleSideEffects: "no-treeshake" };
      } catch {
        // Not actually JSON — empty tarball file, JSONC, or a non-JSON file
        // reached via the .json extension guess. Degrade to an empty object
        // rather than failing the whole bundle.
        warnings?.push(`"${id}" has a .json extension but is not valid JSON — exporting {}`);
        // moduleType must be pinned — rolldown otherwise re-infers "json" from
        // the extension and feeds this JS back to its JSON parser.
        return {
          code: "export default {};",
          map: null,
          moduleType: "js",
          moduleSideEffects: "no-treeshake",
        };
      }
    }
    // Strip shebangs — `#!/usr/bin/env node` bin entries (dotenv, parcel) are
    // not parseable JS.
    if (contents.startsWith("#!")) contents = contents.replace(/^#![^\n]*(\n|$)/, "");
    // Packages that capture `import.meta.url` (vite's package-dir probes,
    // `createRequire(import.meta.url)`, `fileURLToPath(import.meta.url)`)
    // assume a file: URL in Node — a blob: URL inside the bundle would make
    // those `new URL(..., import.meta.url)` calls throw at module init.
    // Bind it to a synthetic file: URL for the VFS path so the package-dir
    // arithmetic (`new URL('../../..', import.meta.url)`, dirname, resolve)
    // sees a well-formed absolute path under the VFS root.
    if (contents.includes("import.meta.url")) {
      contents = replaceImportMetaUrl(contents, `file://${id}`);
    }
    if (contents.includes("import.meta.dirname")) {
      contents = replaceImportMetaKey(contents, "dirname", resolveDir);
    }
    if (contents.includes("import.meta.filename")) {
      contents = replaceImportMetaKey(contents, "filename", id);
    }
    // After the keyed rewrites consumed every `import.meta.<prop>` occurrence,
    // any remaining bare `import.meta` object reference still carries the
    // bundle's blob:/http: URL — fatal to fileURLToPath consumers receiving
    // the object wholesale (meow's `importMeta` option, issue #396).
    if (contents.includes("import.meta")) {
      contents = replaceBareImportMeta(contents, `file://${id}`);
    }
    // A `.js` file with CommonJS markers is CommonJS. Files that write
    // their exports (HAS_EXPORTS_WRITE) are left raw: rolldown >=1.3 wraps
    // them natively with Node-exact circular and object-literal semantics
    // (proven against upstream: circular pairs return partial exports, and
    // `import { getter }` of a `module.exports = { getter }` module works).
    // Rolldown's own detection still misses files that only *require* —
    // no exports writes (parcel's `lib/bin.js`: `require('./cli')`) — those
    // classify "unknown", and `import x from "<that file>"` then fails the
    // build with MISSING_EXPORT "default". Convert only those here.
    const heuristicProbe =
      ext === ".js" ? stripStringsAndComments(contents) : contents;
    if (
      ext === ".js" &&
      LOOKS_CJS.test(heuristicProbe) &&
      !HAS_DEFAULT_EXPORT.test(heuristicProbe) &&
      (cjsInterop === "convert" || !HAS_EXPORTS_WRITE.test(heuristicProbe))
    ) {
      const converted = cjsToEsm(contents, id, (spec) =>
        spec.startsWith(".") || spec.startsWith("/")
          ? resolveFile(vfs, joinPath(resolveDir, spec))
          : resolveBarePackage(vfs, resolveDir, spec, true),
      );
      if (converted !== undefined) {
        if (usage) usage.conversions.cjs += 1;
        // No warning: the conversion is a routine internal transform, and
        // every CommonJS dependency in a package tree would otherwise add a
        // line of noise to the probe output (winston pulls 20+ such files).
        // A conversion that actually breaks the build surfaces as a rolldown
        // error, which is already reported.
        return {
          code: converted,
          map: null,
          moduleSideEffects: "no-treeshake",
        };
      }
    }
    // Prepend __dirname/__filename for CJS-style implicit globals
    const prelude =
      implicitGlobalDecl("__filename", JSON.stringify(id), contents) +
      implicitGlobalDecl("__dirname", JSON.stringify(resolveDir), contents);
    // esbuild's dual-format wrapper hides the exports behind a param-shadowed
    // `module` — append a default export of the captured api var (typescript).
    const esbuildDefault = ext === ".js" ? esbuildWrapperDefaultExport(contents) : "";
    return {
      code: (prelude ? prelude + "\n" : "") + contents + esbuildDefault,
      map: null,
      moduleSideEffects: "no-treeshake",
    };
  },
});

/**
 * Last-resort resolver: a bare specifier that isn't installed (or whose
 * exports shape this resolver can't yet follow) is marked `external` and
 * rewritten to an esm.sh URL instead of failing the whole bundle — the same
 * CDN fallback `PackageManager` already uses for the install-time import map.
 * Runs after `vfsPlugin`, whose resolveId returns `null` for unresolved bare
 * specifiers so rolldown falls through to this plugin.
 */
const esmShFallbackPlugin = (vfs: VfsBus, warnings: string[]): Plugin => ({
  name: "bolo-esm-sh-fallback",
  async resolveId(id, importer) {
    if (id.startsWith(".") || id.startsWith("/") || id.startsWith("#")) return null;
    // Already a fully-qualified URL (e.g. package-runner.ts writes
    // `import x from 'https://esm.sh/axios'` directly) — leave it as-is
    // rather than treating "https:" as a bare package name and rebuilding
    // it through buildEsmShUrl, which doubles the esm.sh prefix.
    if (id.startsWith("https://") || id.startsWith("http://")) return { id, external: true };
    // Any other scheme (`node:`, `jsr:`, `data:`, `blob:`, virtual ids) has
    // no esm.sh equivalent — returning null lets rolldown report an honest
    // unresolved-import error instead of fetching a garbage CDN URL. Bare
    // builtin names without the `node:` prefix are covered by the set check.
    if (id.includes(":")) return null;
    if (NODE_BUILTIN_NAMES.has(id)) return null;

    const importerDir = importer ? dirname(importer) : "/";
    const isScoped = id.startsWith("@");
    const parts = id.split("/");
    const name = isScoped ? parts.slice(0, 2).join("/") : parts[0];
    const subpath = (isScoped ? parts.slice(2) : parts.slice(1)).join("/");
    const pkgDir = findPackageDir(vfs, importerDir, name);
    const version = pkgDir
      ? (readPackageJson(vfs, pkgDir).version as string | undefined)
      : undefined;
    const url = subpath
      ? `${buildEsmShUrl(name, version)}/${subpath}`
      : buildEsmShUrl(name, version);

    warnings.push(
      `"${id}" could not be resolved off the installed node_modules — falling back to ${url}`,
    );

    return { id: url, external: true };
  },
});

/**
 * Bundle-time alias: a curated native addon whose npm package cannot execute
 * in the browser is aliased to its WASM/pure-JS variant *before* the bundled
 * node_modules tree is even read. This is the complement of the runtime
 * `nativeAddonLoader` seam (native-addon-resolver.ts): that seam only sees
 * post-bundle `require('*.node')` calls, but packages like argon2 resolve
 * their binding through `node-gyp-build`, whose directory probes
 * (`build/Release`, `prebuilds/<platform>-<arch>`) run at *module init* and
 * throw "No native build was found" long before any `.node` require would
 * fire — the variant exports sit in `NATIVE_ADDON_WASM_VARIANTS` (the same
 * table the runtime loader consults) and the alias module ships the variant's
 * real exports, so `import argon2 from 'argon2'` works instead of dying in a
 * loader that exists only on native Node.
 *
 * Registered BEFORE vfsPlugin so the alias wins over the installed package's
 * own resolution. The externalized URL rides the same esm.sh path as the
 * fallback resolver — esm.sh serves the variant's browser build (argon2-wasm
 * embeds its WASM as base64; bcryptjs is pure JS), which is exactly what the
 * warm-up loader (`esmShAddonModuleLoader`) imports for the runtime seam.
 *
 * Verified in-container (compat-harness probes, apps/compat-harness):
 * - argon2 → argon2-wasm: PASS. The WASM API differs from node-argon2 —
 *   hash() resolves to { hash, hashHex, encoded } and there is no verify().
 * - bcrypt → bcryptjs: PASS (pure JS, same API).
 * - lightningcss → lightningcss-wasm: PASS, but its init() needs an explicit
 *   wasm URL — the default `new URL('...', import.meta.url)` cannot resolve
 *   inside the bundled data:/blob: module scope.
 */
const LIGHTNINGCSS_INIT_VIRTUAL_ID = "\0bolo:lightningcss-wasm-init";
const LIGHTNINGCSS_WASM_BINARY_URL =
  "https://cdn.jsdelivr.net/npm/lightningcss-wasm@1.33.0/lightningcss_node.wasm";

/**
 * `@rspack/browser` loads its WASI artifact with
 * `fetch(new URL('./rspack.wasm32-wasi.wasm', import.meta.url))` at module
 * top level. After bundling, import.meta.url points at the harness origin
 * where no wasm file exists, so the import dies with a bare "Failed to
 * fetch". The artifact bytes are already in the container — the npm
 * installer extracts the whole tarball into the vfs — so the honest fix is
 * a blob URL built from those bytes at runtime. The upstream module reads
 * `globalThis.RSPACK_WASM_URL` first, but nothing can set it before the
 * hoisted import evaluates, so instead we rewrite the URL expression during
 * bundling: an fs-shim read of the wasm file (its vfs path is derived from
 * the resolved module path, so version and layout always match the install)
 * wrapped in a same-runtime Blob. No CDN, no network, no version pinning.
 */
const RSPACK_WASI_ENTRY =
  /node_modules\/\.pnpm\/[^/]*@rspack\+browser[^/]*\/node_modules\/@rspack\/browser\/dist\/rspack\.wasi-browser\.js$|node_modules\/@rspack\/browser\/dist\/rspack\.wasi-browser\.js$/;
const RSPACK_WASM_URL_EXPR =
  /new URL\(['"]\.\/rspack\.wasm32-wasi\.wasm['"],\s*import\.meta\.url\)\.href/g;

const rspackWasmUrlPlugin = (vfs: VfsBus): Plugin => ({
  name: "bolo-rspack-wasm-url",
  // resolveId/load rather than transform: transform-hook results provably
  // reach the output in native rolldown but did not take effect through the
  // in-container WASI bridge (measured 2026-12-03), while load-provided
  // source demonstrably does — the lightningcss virtual-module precedent.
  // Ordered before vfsPlugin so the patched source wins.
  resolveId(id, importer) {
    if (!id.endsWith("rspack.wasi-browser.js")) return null;
    const importerDir = importer ? dirname(importer) : "/";
    if (!(id.startsWith(".") || id.startsWith("/"))) return null;
    const resolved = resolveFile(vfs, id.startsWith("/") ? id : joinPath(importerDir, id));
    if (!resolved || !RSPACK_WASI_ENTRY.test(resolved)) return null;
    // Return the real path un-prefixed: a \0-virtual id would corrupt
    // dirname(importer) for every bare import inside the module, breaking
    // downstream package resolution. Plugin order decides load() anyway.
    return resolved;
  },
  load(id) {
    if (!RSPACK_WASI_ENTRY.test(id)) return null;
    const realPath = id;
    const code = vfs.hot.readFileSync(realPath, "utf8") as string;
    if (typeof code !== "string" || !RSPACK_WASM_URL_EXPR.test(code)) return null;
    RSPACK_WASM_URL_EXPR.lastIndex = 0;
    const wasmPath = realPath.replace(/rspack\.wasi-browser\.js$/, "rspack.wasm32-wasi.wasm");
    const blobExpr =
      "(globalThis.RSPACK_WASM_URL || (() => {" +
      " const bytes = __boloRspackReadFileSync(" +
      JSON.stringify(wasmPath) +
      ");" +
      " return URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' }));" +
      " })())";
    let rewritten = code.replace(RSPACK_WASM_URL_EXPR, blobExpr);
    // Same class of failure one level down: the async-work pool spawns a
    // classic worker whose bootstrap is `importScripts("<url>")` where the
    // url is `new URL('./wasi-worker-browser.mjs', import.meta.url)` — again
    // a harness-origin path that serves nothing. Blob-url the worker entry
    // from the vfs bytes too; classic workers may importScripts blob: URLs
    // from the same origin, and the bytes are the exact installed version.
    const workerPath = realPath.replace(/rspack\.wasi-browser\.js$/, "wasi-worker-browser.mjs");
    const workerBlobExpr =
      "URL.createObjectURL(new Blob([__boloRspackReadFileSync(" +
      JSON.stringify(workerPath) +
      ", 'utf8')], { type: 'text/javascript' }))";
    rewritten = rewritten.replace(
      /new URL\(['"]\.\/wasi-worker-browser\.mjs['"],\s*import\.meta\.url\)/g,
      workerBlobExpr,
    );
    // emnapi's wasi-thread manager detects Node (correctly — bolo emulates
    // it) and then uses node-style worker refs on what are, in the browser
    // build, DOM Worker instances: `worker.once(...)`, `worker.unref()`.
    // Node semantics for these are trivially shimmed over the DOM event
    // model; unpached this dies as `worker.once is not a function` inside
    // ThreadManager.allocatePoolWorker.
    const workerPatch = [
      "if (typeof Worker === 'function' && !Worker.prototype.once) {",
      " Worker.prototype.once = function(ev, fn) { const h = (e) => { this.removeEventListener(ev, h); fn(e); }; this.addEventListener(ev, h); return this; };",
      " if (!Worker.prototype.on) Worker.prototype.on = function(ev, fn) { this.addEventListener(ev, fn); return this; };",
      " if (!Worker.prototype.unref) Worker.prototype.unref = function() { return this; };",
      " if (!Worker.prototype.ref) Worker.prototype.ref = function() { return this; };",
      "}",
    ].join("\n");
    const prelude =
      "import { readFileSync as __boloRspackReadFileSync } from 'node:fs';\n" + workerPatch + "\n";
    return prelude + rewritten;
  },
});

const nativeAddonVariantPlugin: Plugin = {
  name: "bolo-native-addon-variant",
  resolveId(id) {
    const name = barePackageName(id);
    // Exact-name matches only — the variant replaces the whole package entry,
    // so an `argon2/hash` subpath import would point at a file the variant
    // does not ship; leave those (and non-catalogued packages) untouched.
    if (name !== id || !NATIVE_ADDON_WASM_VARIANTS[name]) return null;
    // lightningcss-wasm is a napi-wasm module whose transform/export table is
    // uninitialized until its async init() runs with the wasm binary. Native
    // lightningcss needs no such step, so consumers (including vite's css
    // pipeline) never call it with a resolvable URL. Route through a wrapper
    // that intercepts init() and supplies the CDN wasm URL when the consumer
    // passes none (or one that cannot resolve inside the bundle scope).
    if (name === "lightningcss") return LIGHTNINGCSS_INIT_VIRTUAL_ID;
    const url = buildEsmShUrl(NATIVE_ADDON_WASM_VARIANTS[name]);
    return { id: url, external: true };
  },
  load(id) {
    if (id !== LIGHTNINGCSS_INIT_VIRTUAL_ID) return null;
    const url = buildEsmShUrl(NATIVE_ADDON_WASM_VARIANTS.lightningcss);
    // `import init, * as api` — init is the default export; the namespace is
    // needed to forward the default. Both re-export statements stay external,
    // so the wrapper itself is tiny and the esm.sh module is shared with any
    // other consumer of the same URL.
    // No top-level await: webpack's css-minimizer plugin reaches lightningcss
    // through require(), and rolldown rejects require() of a TLA module.
    // Consumers of lightningcss-wasm always call init() themselves before
    // transforming (the upstream contract), so intercepting init is
    // equivalent for them and require-compatible for everyone. Their input
    // is honored when given — the CDN fallback only covers the bare
    // init()/import.meta.url-relative cases that can never resolve inside a
    // bundled blob scope.
    return [
      `import __lcss_initReal, * as __lcss_api from ${JSON.stringify(url)};`,
      // Eagerly start initialization with the CDN artifact so consumers that
      // transform without an init() call (vite's minify path) still observe
      // an initialized module — init() is a promise, and evaluation order
      // gives it several microtasks of head start. A consumer's bare init()
      // reuses the same promise so wasm never initializes twice.
      `const __lcss_promise = __lcss_initReal(${JSON.stringify(LIGHTNINGCSS_WASM_BINARY_URL)});`,
      `const __lcss_init = (input) => (input == null ? __lcss_promise : __lcss_initReal(input));`,
      `export * from ${JSON.stringify(url)};`,
      `export default __lcss_init;`,
    ].join("\n");
  },
};

/**
 * Subpath → file map for the browser build of `rolldown`. The native `rolldown`
 * npm package is a napi-rs native addon; no platform binding exists in the
 * browser container, so importing it throws "Cannot find native binding" at
 * module init. `@rolldown/browser` is the same public API compiled to WASI.
 *
 * Only the entries vite actually imports are mapped; the `browser` variants
 * are required for the ones that pull in the WASM binding (`index`,
 * `utils`, `experimental`) — the rest are pure JS.
 */
const ROLLDOWN_BROWSER_SUBPATHS: Record<string, string> = {
  "": "index.browser.mjs",
  "/utils": "utils-index.browser.mjs",
  "/plugins": "plugins-index.browser.mjs",
  "/parseAst": "parse-ast-index.mjs",
  "/experimental": "experimental-index.browser.mjs",
  "/filter": "filter-index.mjs",
};

/**
 * Bundle-time alias: bare `rolldown` imports (and its subpaths) are rewritten
 * to the host-provided same-origin `@rolldown/browser` URL and left EXTERNAL.
 *
 * The URL must be same-origin and served over http(s): the browser build does
 * `new Worker(new URL('./wasi-worker-browser.mjs', import.meta.url))`, and a
 * classic/module worker cannot load a cross-origin script — the same
 * constraint that rules out the esm.sh CDN fallback (see the header comment
 * above `getRolldown`). Keeping the import external (rather than inlining the
 * module into the bundle) is what preserves `import.meta.url` resolution: an
 * inlined copy would run from the bundle's own `blob:` URL and the worker
 * URL would not resolve.
 *
 * Registered BEFORE vfsPlugin so the alias wins over the installed native
 * package's own resolution. Hosts that do not set `__rolldownBrowserUrl`
 * keep today's behavior (the native package resolves from node_modules and
 * dies at init, or the esm.sh fallback catches the unresolved bare import).
 */
const createRolldownBrowserAliasPlugin = (onUse: () => void): Plugin => ({
  name: "bolo-rolldown-browser-alias",
  resolveId(id) {
    const base = globalThis.__rolldownBrowserUrl;
    if (!base) return null;
    if (id !== "rolldown" && !id.startsWith("rolldown/")) return null;
    const subpath = id === "rolldown" ? "" : id.slice("rolldown".length);
    const file = ROLLDOWN_BROWSER_SUBPATHS[subpath];
    if (!file) return null;
    const sep = base.endsWith("/") ? "" : "/";
    onUse();
    return { id: `${base}${sep}${file}`, external: true };
  },
});

/**
 * Prelude injected into bundles that execute rolldown/browser. Rolldown's
 * WASI binding performs filesystem resolution against its own memfs volume,
 * not against the host `node:fs` shim Vite uses. Bridge the two lazily: reads
 * copy the requested host path into rolldown's memfs on demand, while writes
 * are mirrored back to the host filesystem. This keeps the common dev-server
 * flow live without eagerly duplicating node_modules, and makes build output
 * visible to the container filesystem.
 */
const rolldownFsBridgePrelude = (base: string): string => `
const __bc_rolldownBase = ${JSON.stringify(base)};
const __bc_rolldownExperimental = await import(__bc_rolldownBase + (__bc_rolldownBase.endsWith("/") ? "" : "/") + "experimental-index.browser.mjs");
const __bc_rolldownMemfs = __bc_rolldownExperimental.memfs;
const __bc_hostFs = globalThis.__browserContainers?.shims?.fs;
if (__bc_rolldownMemfs?.fs && __bc_hostFs && !__bc_rolldownMemfs.fs.__boloHostBridge) {
  const __bc_rfs = __bc_rolldownMemfs.fs;
  const __bc_isAbs = (value) => typeof value === "string" && value.startsWith("/");
  const __bc_parent = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
  const __bc_copyPath = (path) => {
    let stat;
    try { stat = __bc_hostFs.statSync(path); } catch { return; }
    if (stat.isDirectory()) {
      __bc_rfs.mkdirSync(path, { recursive: true });
      let entries = [];
      try { entries = __bc_hostFs.readdirSync(path); } catch { return; }
      for (const entry of entries) {
        const child = path === "/" ? "/" + entry : path + "/" + entry;
        try {
          const childStat = __bc_hostFs.statSync(child);
          if (childStat.isDirectory()) __bc_rfs.mkdirSync(child, { recursive: true });
          else if (childStat.isFile() && !__bc_rfs.existsSync(child)) __bc_rfs.writeFileSync(child, new Uint8Array(0));
        } catch {}
      }
      return;
    }
    if (stat.isFile()) {
      __bc_rfs.mkdirSync(__bc_parent(path), { recursive: true });
      __bc_rfs.writeFileSync(path, __bc_hostFs.readFileSync(path));
      return;
    }
    if (stat.isSymbolicLink?.()) {
      try {
        if (!__bc_rfs.existsSync(path)) __bc_rfs.symlinkSync(__bc_hostFs.readlinkSync(path), path);
      } catch {}
    }
  };
  const __bc_readThrough = (path) => {
    if (!__bc_isAbs(path)) return;
    try { if (__bc_hostFs.existsSync(path)) __bc_copyPath(path); } catch {}
  };
  for (const __bc_name of ["existsSync", "statSync", "lstatSync", "readFileSync", "readdirSync", "realpathSync"]) {
    const __bc_original = __bc_rfs[__bc_name];
    if (typeof __bc_original !== "function") continue;
    __bc_rfs[__bc_name] = function (...args) {
      __bc_readThrough(args[0]);
      return __bc_original.apply(this, args);
    };
  }
  const __bc_nativeRealpath = __bc_rfs.realpathSync?.native;
  if (typeof __bc_nativeRealpath === "function") {
    __bc_rfs.realpathSync.native = function (...args) {
      __bc_readThrough(args[0]);
      return __bc_nativeRealpath.apply(this, args);
    };
  }
  for (const __bc_name of ["writeFileSync", "mkdirSync", "rmSync", "rmdirSync", "unlinkSync", "renameSync", "symlinkSync", "copyFileSync", "appendFileSync"]) {
    const __bc_original = __bc_rfs[__bc_name];
    const __bc_hostWrite = __bc_hostFs[__bc_name];
    if (typeof __bc_original !== "function" || typeof __bc_hostWrite !== "function") continue;
    __bc_rfs[__bc_name] = function (...args) {
      const result = __bc_original.apply(this, args);
      try { __bc_hostWrite.apply(__bc_hostFs, args); } catch {}
      return result;
    };
  }
  // Output direction: files written inside the WASI sandbox (rolldown's
  // bundle.write emits through fd-level operations that bypass the mirrored
  // convenience methods above) exist only in the rolldown memfs. Mirror them
  // to the host when the fd closes: openSync records write-fds, closeSync
  // copies the finished file wholesale. This keeps every read path untouched
  // — patching host reads to lazily merge memfs content re-entered the fs
  // shim mid-RPC and wedged vite.build() (attempted and reverted).
  const __bc_writeFds = new Map();
  const __bc_origOpenSync = __bc_rfs.openSync;
  if (typeof __bc_origOpenSync === "function") {
    __bc_rfs.openSync = function (path, flags, ...rest) {
      const fd = __bc_origOpenSync.call(this, path, flags, ...rest);
      try {
        const write = typeof flags === "string" ? /[wa+]/.test(flags) : typeof flags === "number" && (flags & 3) !== 0;
        if (write && __bc_isAbs(path)) __bc_writeFds.set(fd, path);
      } catch {}
      return fd;
    };
  }
  const __bc_mirrorToHost = (path) => {
    try {
      if (!__bc_rfs.existsSync(path)) return;
      const stat = __bc_rfs.statSync(path);
      if (!stat.isFile()) return;
      __bc_hostFs.mkdirSync(__bc_parent(path), { recursive: true });
      __bc_hostFs.writeFileSync(path, __bc_rfs.readFileSync(path));
    } catch {}
  };
  const __bc_origCloseSync = __bc_rfs.closeSync;
  if (typeof __bc_origCloseSync === "function") {
    __bc_rfs.closeSync = function (fd) {
      const path = __bc_writeFds.get(fd);
      if (path) {
        __bc_writeFds.delete(fd);
        __bc_mirrorToHost(path);
      }
      return __bc_origCloseSync.apply(this, arguments);
    };
  }
  Object.defineProperty(__bc_rfs, "__boloHostBridge", { value: true });
}
`;

const registryShimExpr = (name: string): string =>
  `globalThis.__browserContainers.shims[${JSON.stringify(name)}]`;

/**
 * Locates the live shim backing a builtin, along with the bundle-runtime
 * expression that re-reads it from `globalThis.__browserContainers.shims`.
 * Subpath builtins (`fs/promises`, `assert/strict`, `util/types`, ...) try
 * three shapes in order: a registry key of their own (e.g. `timers/promises`),
 * a property on the parent shim (`fs.promises`, `path.posix`), and — for the
 * entries in SUBPATH_SELF_ALIASES — the parent object itself.
 */
const resolveShim = (
  builtin: string,
  getShim?: (builtin: string) => Record<string, unknown> | undefined,
): { expr: string; shim: Record<string, unknown> } | undefined => {
  const direct = getShim?.(builtin);
  if (direct) return { expr: registryShimExpr(builtin), shim: direct };

  const slash = builtin.indexOf("/");
  if (slash !== -1) {
    const parentName = builtin.slice(0, slash);
    const sub = builtin.slice(slash + 1);
    const selfAlias = SUBPATH_SELF_ALIASES[builtin];
    const lookupName = selfAlias ?? parentName;
    const parent = getShim?.(lookupName);
    if (parent) {
      if (selfAlias) return { expr: registryShimExpr(lookupName), shim: parent };
      const child = parent[sub];
      // `assert.strict` is a callable function-object, so accept functions too.
      if (child && (typeof child === "object" || typeof child === "function")) {
        return {
          expr: `${registryShimExpr(lookupName)}[${JSON.stringify(sub)}]`,
          shim: child as Record<string, unknown>,
        };
      }
    }
  }

  // `node:console` resolves to the banner's process-routed console — there is
  // no registry shim for it. The `__bc_console` reference binds to the
  // banner's injected binding inside the single-file bundle scope.
  if (builtin === "console") return { expr: "__bc_console", shim: {} };
  return undefined;
};

const nodeAliasPlugin = (
  getShim?: (builtin: string) => Record<string, unknown> | undefined,
  warnings?: string[],
  usage?: MutableUsage,
): Plugin => ({
  name: "bolo-node-alias",
  async resolveId(id, _importer, options) {
    const builtin = id.startsWith("node:") ? id.slice(5) : id;
    if (!NODE_BUILTIN_NAMES.has(builtin)) return null;

    if (usage && !(builtin in usage.builtins)) {
      usage.builtins[builtin] = options?.kind ?? "import";
    }
    const resolved = resolveShim(builtin, getShim);
    if (!resolved) {
      warnings?.push(`no browser shim registered for node builtin "node:${builtin}"`);
      return { id, external: true };
    }
    return `bolo-node-shim:${builtin}`;
  },
  async load(id) {
    if (!id.startsWith("bolo-node-shim:")) return null;
    const builtin = id.slice("bolo-node-shim:".length);
    const resolved = resolveShim(builtin, getShim);
    if (!resolved) {
      // Unsupported builtins are left external in resolveId; this branch is defensive.
      return {
        code: `throw new Error("Unsupported node builtin \\"node:${builtin}\\" — no browser shim is registered for it.");`,
        map: null,
      };
    }
    const keys =
      builtin === "console"
        ? BANNER_CONSOLE_KEYS
        : Object.keys(resolved.shim).filter((k) => VALID_JS_IDENTIFIER.test(k));
    // Class-valued shim exports need the banner's `__bc_callCompat` wrapper
    // so `require('events').EventEmitter.call(this)`-style legacy subclassing
    // keeps working — see isClassValue above.
    const shim = resolved.shim;
    const selfIsClass = isClassValue(shim);
    const classKeys = new Set<string>();
    const selfKeys = new Set<string>();
    for (const key of keys) {
      const value = shim[key];
      if (!isClassValue(value)) continue;
      if (value === shim) selfKeys.add(key);
      else classKeys.add(key);
    }
    const contents = shimModuleSource(builtin, keys, resolved.expr, {
      classKeys,
      selfKeys,
      selfIsClass,
      // Callable shims (assert) can't be shallow-copied into a plain object
      // without losing callability — skip the module-object wrap for them.
      moduleIsFunction: typeof (shim as unknown) === "function",
    });
    return { code: contents, map: null };
  },
});

/** Per-key class-compat metadata for {@link shimModuleSource}. */
export interface ShimClassCompat {
  /** Export keys whose shim value is an ES class needing call-compat. */
  readonly classKeys?: ReadonlySet<string>;
  /** Export keys whose value IS the shim object itself (`events.EventEmitter === events`). */
  readonly selfKeys?: ReadonlySet<string>;
  /** The shim itself is an ES class — wrap default and module.exports. */
  readonly selfIsClass?: boolean;
  /** The shim is callable (assert) — a descriptor copy would lose callability. */
  readonly moduleIsFunction?: boolean;
}

/**
 * Source of the virtual module that re-exports a container's live builtin
 * shim. `shimExpr` is the bundle-scope expression yielding the shim object —
 * normally a `__browserContainers.shims[...]` lookup, but subpath aliases read
 * one level deeper (`shims["fs"]["promises"]`) and `console` binds to the
 * banner global.
 *
 * `compat` marks class-valued shim exports for the banner's `__bc_callCompat`
 * wrapper: unenv ships real ES classes where Node's originals are functions
 * (EventEmitter), and bare `Ctor.call(this)` subclassing — the pattern
 * readable-stream/winston still use — throws on a real class. The wrapper is
 * emitted by GLOBALS_BANNER, so this source is only valid inside a bundle.
 */
export const shimModuleSource = (
  builtin: string,
  keys: string[],
  shimExpr?: string,
  compat?: ShimClassCompat,
): string => {
  const selfRef = compat?.selfIsClass ? "__self" : "__shim";
  // Node guarantees builtin-module identity: `require('fs/promises') ===
  // require('fs').promises` and `require('x') === process.getBuiltinModule('x')`.
  // A descriptor copy of the shim would break that (test-fs-promises-exists),
  // so class-valued exports are wrapped IN PLACE on the live shim object —
  // `__bc_callCompat` is WeakMap-cached, making re-wraps idempotent, and the
  // wrapped function preserves construction/instanceof while adding
  // `Ctor.call(this)` compatibility.
  const classKeyList =
    compat && !compat.selfIsClass && !compat.moduleIsFunction ? [...(compat.classKeys ?? [])] : [];
  const moduleRef = selfRef;
  return [
    `const __shim = ${shimExpr ?? registryShimExpr(builtin)};`,
    ...(compat?.selfIsClass ? ["const __self = __bc_callCompat(__shim);"] : []),
    ...(classKeyList.length > 0
      ? [
          "for (const __k of [",
          ...classKeyList.map((k) => JSON.stringify(k) + ","),
          "]) {",
          "  try {",
          "    const __d = Object.getOwnPropertyDescriptor(__shim, __k);",
          "    if (__d && 'value' in __d) {",
          "      Object.defineProperty(__shim, __k, { ...__d, value: __bc_callCompat(__d.value) });",
          "    }",
          "  } catch { /* non-configurable export — named exports still get the wrapper */ }",
          "}",
        ]
      : []),
    `export default ${moduleRef};`,
    // Node's CJS interop: require('assert') is the shim itself, so callable
    // builtins (assert, ...) work as `assert(cond)`. For class shims this is
    // the call-compatible wrapper, so `require('events')` stays both
    // constructable and Ctor.call-able like Node's function constructor.
    `export { ${moduleRef} as "module.exports" };`,
    ...keys.map((k) => {
      if (compat?.selfKeys?.has(k)) return `export const ${k} = __self;`;
      if (compat?.classKeys?.has(k)) {
        return `export const ${k} = __bc_callCompat(__shim[${JSON.stringify(k)}]);`;
      }
      return `export const ${k} = __shim[${JSON.stringify(k)}];`;
    }),
  ].join("\n");
};

const jsrAliasPlugin = (): Plugin => ({
  name: "bolo-jsr-alias",
  async resolveId(id, importer) {
    if (!id.startsWith("jsr:")) return null;
    const mapped = mapJsrSpecifier(id);
    // Delegate to rolldown's own resolver
    return this.resolve(mapped, importer, { skipSelf: true });
  },
});

export const bundleEntry = async (
  entry: string,
  options: BundleEntryOptions,
): Promise<BundleEntryResult> => {
  const warnings: string[] = [];
  let usesRolldownBrowser = false;

  // One memoized VFS view for the whole build — see memoizeVfsHot.
  const vfs = memoizeVfsHot(options.vfs);
  const activityListeners: Array<() => void> = [];
  const noteActivity = () => {
    for (const fn of activityListeners) fn();
  };
  const runAttempt = async () => {
    const rolldown = (await getRolldown()).rolldown;
    const bundle = await rolldown({
      input: entry,
      cwd: options.cwd ?? "/",
      // bolo emulates Node, not a browser: resolve must not apply package
      // "browser" field redirections (ws's browser stub throws and strips
      // every export) and should prefer Node main fields/conditions.
      treeshake: false,
      plugins: [
        createRolldownBrowserAliasPlugin(() => {
          usesRolldownBrowser = true;
        }),
        rspackWasmUrlPlugin(vfs),
        nativeAddonVariantPlugin,
        jsrAliasPlugin(),
        vfsPlugin(vfs, warnings, options.cjsInterop, noteActivity, options.getShim, options.usage),
        nodeAliasPlugin(options.getShim, warnings, options.usage),
        esmShFallbackPlugin(vfs, warnings),
      ],
      transform: {
        define: {
          "process.env.NODE_ENV": JSON.stringify("development"),
          "process.browser": "true",
          // Free references to the timer globals resolve to the banner's injected
          // bindings. They are renamed (and only unbound references rewritten) so a
          // program's own top-level `const { setTimeout } = ...` cannot collide.
          ...Object.fromEntries(TIMER_GLOBALS.map((n) => [n, `__bc_${n}`])),
          // Same trick for the injected Node globals — a bundled module that
          // declares its own `Buffer`/`process`/`console` binding is untouched
          // (define only rewrites unbound references), and the banner never
          // claims the well-known name, so no redeclare error is possible.
          process: "__bc_process",
          Buffer: "__bc_Buffer",
          global: "__bc_global",
          console: "__bc_console",
        },
      },
      onLog(level, log, _logger) {
        if (level !== "warn") return;
        // Rolldown's EVAL warning ("Use of direct eval") fires for Node core
        // tests that legitimately probe eval scoping; the bundle still runs —
        // eval executes in the bundle's function scope, which is the same
        // limitation indirect eval has always had here. Don't surface it as a
        // build warning or compat runs fail on an informational notice.
        const message = String(log);
        if (message.includes("[EVAL]")) return;
        warnings.push(message);
      },
    });

    const result = await bundle.generate({
      format: "es",
      banner: GLOBALS_BANNER.replaceAll("__BC_REQUIRE_CWD__", JSON.stringify(options.cwd ?? "/")),
      // The bundle executes from a single data:/blob: URL — relative chunk
      // imports (dynamic import() splitting) would be unresolvable.
      inlineDynamicImports: true,
      // A hidden source map: not linked from the bundle (no `//# sourceMappingURL`
      // comment), but returned to the caller so a host can resolve stack frames
      // back to the original modules. `sourcesContent` carries the original
      // module texts, so the map is self-contained.
      sourcemap: "hidden",
    });
    return { bundle, result };
  };

  // Wedge mitigation: the browser bundling pipeline intermittently freezes
  // mid-resolution with zero further activity (the lost-wake class documented
  // in docs/internal/vite-build-handoff.md). Detect it via vfs-hook activity:
  // any resolveId/load resets the watchdog; no activity for 12s after at
  // least 20s elapsed means wedged. Abandon the attempt and retry once with a
  // fresh rolldown module instance — the abandonment leaks one wasm instance,
  // which is why retries are capped.
  const attemptWithWatchdog = async (): Promise<{ bundle: unknown; result: unknown } | null> => {
    let lastActivity = Date.now();
    let elapsed0 = Date.now();
    activityListeners.push(() => {
      lastActivity = Date.now();
    });
    const inner = runAttempt() as Promise<{ bundle: unknown; result: unknown }>;
    try {
      return await new Promise((resolve, reject) => {
        // A genuine bundling error (resolution failure, syntax error) rejects
        // straight through — only a timeout resolves null (wedged).
        const iv = setInterval(() => {
          const idle = Date.now() - lastActivity;
          const total = Date.now() - elapsed0;
          if (idle > 12000 && total > 20000) {
            clearInterval(iv);
            resolve(null);
          }
        }, 2000);
        // Single chain: handles both outcomes, clears the timer, and leaves
        // no dangling rejection paths (a finally-derived promise would itself
        // reject unobserved when the bundle errors).
        inner.then(
          (v) => {
            clearInterval(iv);
            resolve(v);
          },
          (e) => {
            clearInterval(iv);
            reject(e);
          },
        );
      });
    } finally {
      activityListeners.pop();
    }
  };

  let wedged = false;
  let attemptOut = await attemptWithWatchdog();
  if (!attemptOut) {
    wedged = true;
    resetBundler();
    attemptOut = await attemptWithWatchdog();
  }
  if (!attemptOut) throw new Error("bundling wedged and retry failed");
  if (wedged) warnings.push("bundling wedged once; recovered via retry");
  const { bundle, result } = attemptOut as {
    bundle: unknown;
    result: { output: Array<{ type: string; code?: string; map?: unknown }> };
  };

  const chunk = result.output.find((o) => o.type === "chunk");
  if (!chunk) throw new Error(`rolldown produced no output for entry "${entry}"`);

  const rolldownBase = usesRolldownBrowser ? globalThis.__rolldownBrowserUrl : undefined;
  const rolldownPrelude = rolldownBase ? rolldownFsBridgePrelude(rolldownBase) : "";
  const rolldownPreludeLines = rolldownPrelude ? rolldownPrelude.split("\n").length - 1 : 0;
  const { code, prependedLines } = routeCjsThroughWrapper(
    `${rolldownPrelude}${chunk.code}`,
    options.cwd ?? "/",
  );
  const rawMap = toRawSourceMap(chunk.map);
  return {
    code,
    warnings,
    usage: options.usage,
    // The CJS helper is prepended after the map was rendered — shift the map
    // so its generated lines match the shipped code.
    map: rawMap ? shiftSourceMapLines(rawMap, prependedLines + rolldownPreludeLines) : undefined,
  };
};

/**
 * Normalises rolldown's source map into the plain v3 shape the runtime's
 * source-map reader consumes. Rolldown's map is already v3; the conversion
 * exists to drop the bundler's extra fields and to keep the result
 * structurally-cloneable (it crosses a `postMessage` boundary to the process
 * worker).
 */
const toRawSourceMap = (map: unknown): RawBundleSourceMap | undefined => {
  if (!map || typeof map !== "object") return undefined;
  const raw = map as {
    version?: unknown;
    sources?: unknown;
    sourcesContent?: unknown;
    mappings?: unknown;
    names?: unknown;
  };
  if (!Array.isArray(raw.sources) || typeof raw.mappings !== "string") return undefined;
  return {
    version: typeof raw.version === "number" ? raw.version : 3,
    sources: raw.sources.map((s) => String(s)),
    sourcesContent: Array.isArray(raw.sourcesContent)
      ? raw.sourcesContent.map((c) => (c === null || c === undefined ? null : String(c)))
      : undefined,
    mappings: raw.mappings,
    names: Array.isArray(raw.names) ? raw.names.map((n) => String(n)) : undefined,
  };
};

/**
 * Rolldown emits every bundled module inside a `//#region <path>` block, and
 * a CommonJS module's body is wrapped in rolldown's `__commonJSMin` helper.
 * Node compiles CJS files with `Module.wrapper` at require time, and a program
 * may customize that wrapper before the require — the wrapper then has to
 * apply, which an inlined body cannot honor.
 *
 * This rewrites each CJS region's helper call to `__bc_cjsModule(path, body)`,
 * which checks the live `Module.wrapper` at require time and falls back to a
 * runtime compile of the file when the program changed it. The rewrite is a
 * no-op when the output has no region markers (the bundler's format may
 * change), so the bundle keeps working.
 *
 * The helper is emitted here rather than in `GLOBALS_BANNER`: the banner is
 * prepended before rolldown's render pass, so its top-level declarations go
 * through the same dead-code elimination as the bundled modules and a helper
 * only referenced from a rewritten region can be dropped.
 */
const CJS_MODULE_HELPER = `
// CommonJS modules compiled by Node run through \`Module.wrapper\`, which a
// program may customize before requiring them (test-module-wrap prepends a
// statement to \`Module.wrapper[0]\` and expects the required file to run it).
// Rolldown inlines a CJS module's body, so the customized wrapper would never
// apply — this helper re-checks the live wrapper at require time and, when
// the program changed it, compiles the module from the VFS with that wrapper
// (the module shim's \`__compileCjs\`), exactly like Node does.
var __bc_cjsModule = (path, cb) => {
  var mod;
  return () => {
    if (mod) return mod.exports;
    var shim = __bcGlobals()?.shims?.module;
    if (shim && typeof shim.__compileCjs === 'function' && shim.__isDefaultWrapper?.() === false) {
      mod = { exports: shim.__compileCjs(path) };
      return mod.exports;
    }
    mod = { exports: {} };
    cb(mod.exports, mod);
    return mod.exports;
  };
};
`;

/**
 * Rewrites the CJS regions in a bundle to route through `__bc_cjsModule`.
 *
 * Returns the rewritten code *and* the number of lines the CJS helper
 * prepends: the helper is added after the bundler rendered the chunk, so
 * every generated line moves down by that many — the source map has to be
 * shifted to match (see `shiftSourceMapLines`).
 */
const routeCjsThroughWrapper = (
  code: string,
  cwd: string,
): { code: string; prependedLines: number } => {
  if (!code.includes("//#region ") || !code.includes("__commonJSMin(")) {
    return { code, prependedLines: 0 };
  }
  const regionPattern = /\/\/#region ([^\n]*)\n([\s\S]*?)\n\/\/#endregion/g;
  let routed = false;
  const rewritten = code.replace(regionPattern, (match, path: string, body: string) => {
    if (!body.includes("__commonJSMin(")) return match;
    // Virtual ids (\0rolldown/runtime.js, bolo-node-shim:*, missing-module
    // stubs) have no VFS file for the runtime compile to read; leave those on
    // the plain helper. Only real bundle-relative file paths are routed.
    if (path.startsWith("\0") || path.includes(":")) return match;
    routed = true;
    // The region marker carries the module id relative to the bundle's cwd
    // (rolldown prints it that way); the runtime loader needs the absolute
    // VFS path.
    const absolute = path.startsWith("/") ? path : joinPath(cwd, path);
    const next = body.replace("__commonJSMin(", `__bc_cjsModule(${JSON.stringify(absolute)}, `);
    return `//#region ${path}\n${next}\n//#endregion`;
  });
  if (!routed) return { code: rewritten, prependedLines: 0 };
  return { code: CJS_MODULE_HELPER + rewritten, prependedLines: lineCount(CJS_MODULE_HELPER) };
};

/** The number of lines in `text` (a trailing newline does not add a line). */
const lineCount = (text: string): number => {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.length;
};

/**
 * Shifts a source map's mappings down by `lines` generated lines.
 *
 * Prepending code to a rendered chunk (the CJS helper) moves every generated
 * line, so the map's line indices no longer match the code. A source map's
 * `mappings` is `;`-separated per generated line, so the shift is a prefix of
 * empty lines.
 */
const shiftSourceMapLines = (map: RawBundleSourceMap, lines: number): RawBundleSourceMap => {
  if (lines <= 0) return map;
  return { ...map, mappings: `${";".repeat(lines)}${map.mappings}` };
};

export interface TransformScriptOptions {
  /** Defaults to `'ts'` — accepts plain JS too, since that's a subset. */
  readonly loader?: "ts" | "tsx" | "js" | "jsx";
}

export interface TransformScriptResult {
  readonly code: string;
  readonly warnings: string[];
}

/**
 * Single-file TypeScript-to-JS transform (no bundling, no module resolution)
 * via oxc-transform — used by the QuickJS agent sandbox in place of
 * its previous hand-rolled regex type-stripper, which used non-greedy
 * `[\s\S]*?\}` matches that broke on nested object types/interfaces and
 * couldn't handle decorators or multi-line generic constraints correctly.
 */
export const transformScript = async (
  code: string,
  options?: TransformScriptOptions,
): Promise<TransformScriptResult> => {
  const oxc = await getOxc();
  const lang = options?.loader ?? "ts";
  // ponytail: use transformSync to bypass the napi async-work queue entirely.
  // Even with asyncWorkPoolSize: 0, sync avoids any chance of queue starvation;
  // cost is main-thread block for tens of ms per file, irrelevant for preview.
  const result = oxc.transformSync(`input.${lang}`, code, { sourceType: "module" });
  if (result.errors?.length) {
    throw new Error(result.errors.map((e: any) => e.message).join("\n"));
  }
  return {
    code: result.code,
    warnings: result.errors?.map((e: any) => e.message) ?? [],
  };
};
