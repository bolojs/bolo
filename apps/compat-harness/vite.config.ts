import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, searchForWorkspaceRoot, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { nodeWebShims } from "@bolojs/node-web-shims/vite-plugin";

const shimsDir = fileURLToPath(new URL("../../packages/node-web-shims/dist/", import.meta.url));
// Same rationale as apps/demo/vite.config.ts: unenv's own runtime modules
// import deep subpaths directly (e.g. `stream.mjs` imports
// `node:stream/promises`) with no dedicated wrapper in node-web-shims, so
// resolve straight to unenv's module — from node-web-shims' own package
// scope, not this app's, since this app has no direct unenv dependency.
const requireFromNodeWebShims = createRequire(
  fileURLToPath(new URL("../../packages/node-web-shims/package.json", import.meta.url)),
);
const streamPromisesShim = requireFromNodeWebShims.resolve("unenv/node/stream/promises");

const requireFromApp = createRequire(import.meta.url);

// Absolute path to the installed `@rolldown/browser` package's `dist/` dir.
// The harness publishes it to the container's bundler as a same-origin URL
// (`__rolldownBrowserUrl` seam in packages/wasm-registry/src/bundle.ts) so
// bare `rolldown` imports — vite 8.x statically imports the native `rolldown`
// package, which has no browser binding and dies at module init — resolve to
// the browser build instead. Serving it from this origin (Vite's `/@fs/`
// prefix, kept un-pre-bundled via optimizeDeps.exclude) keeps
// `import.meta.url` resolvable for its WASI worker, which a cross-origin
// (esm.sh) URL cannot do.
//
// Resolved from wasm-registry's scope (it owns the dependency); the pnpm
// store path changes with the installed version, so resolve it at
// config-load time rather than hardcoding it.
// The external browser build must match the rolldown ABI expected by the
// upstream Vite package executed inside the container (the real-Vite probe
// currently installs vite 8.4.x, whose dependency range is rolldown ~1.3.4).
// wasm-registry independently tracks the @rolldown/browser version used by
// bolo's own bundler, so the harness carries an explicit versioned alias
// rather than accidentally coupling the two independent runtime planes.
const rolldownBrowserDist = path.join(
  path.dirname(requireFromApp.resolve("@rolldown/browser-vite/package.json")),
  "dist",
);

// vite-plugin-node-polyfills@0.28.0 injects internal imports
// (`vite-plugin-node-polyfills/shims/buffer` etc.) that Rollup's commonjs
// plugin under Vite 6 can't resolve (tries to open the path as a literal file).
// Pre-resolve them via a plugin hook that runs before commonjs.
const resolvePolyfillsShim = (): Plugin => ({
  name: "resolve-polyfills-shims",
  enforce: "pre",
  resolveId(source: string) {
    if (source.startsWith("vite-plugin-node-polyfills/shims/")) {
      const resolved = requireFromApp.resolve(source);
      // Prefer ESM (.js) over CJS (.cjs) — Vite 6's CJS interop misses
      // `exports.default` in these shims due to their __esModule marker.
      const esm = resolved.replace(/\.cjs$/, ".js");
      return existsSync(esm) ? esm : resolved;
    }
    return null;
  },
});

// Rewrite the browser dist's Node-only internal import chains to their
// `.browser` equivalents (the `browser` condition only applies to Vite's
// *own* resolver, not to files served raw via /@fs/):
// - `shared/parse-BOsKGaik.mjs` (the parseAst chain) → imports
//   `rolldown-binding.wasi.cjs` (native napi CJS) which has no browser
//   binding; point it at `rolldown-binding.wasi-browser.js` instead.
// - `utils-index.browser.mjs` imports `node:fs`/`node:events` for its
//   watcher helpers — dead code paths behind feature checks, but the static
//   import still has to parse in the browser realm, so route them to the
//   harness's own shims.
const browserChainRewrite = (): Plugin => ({
  name: "rewrite-rolldown-browser-chains",
  transform(code, id) {
    if (!id.includes("@rolldown/browser/dist")) return null;
    let out = code;
    const bare = id.split("?")[0];
    if (id.includes("/dist/shared/") || /rolldown-binding\.wasi\.cjs/.test(out)) {
      // Browser entrypoints reuse hash-shared chunks whose imports still point
      // at the napi CJS binding. Rewrite every such relative import, regardless
      // of the version-specific chunk hash, to the WASI browser binding.
      out = out.replace(
        /from (["'])\.\.\/rolldown-binding\.wasi\.cjs\1/g,
        'from "../rolldown-binding.wasi-browser.js"',
      );
    }
    if (bare.endsWith("utils-index.browser.mjs")) {
      // Watcher helpers import node builtins for feature-probed code paths
      // that never run in the browser — route to unenv so the static import
      // parses in the browser realm.
      out = out
        .replace(/from "node:fs"/, 'from "/src/rolldown-node-fs-stub.mjs"')
        .replace(/from "node:events"/, `from "${shimsDir}events.js"`);
    }
    if (out !== code) return { code: out, map: null };
    return null;
  },
});

export default defineConfig({
  plugins: [
    browserChainRewrite(),
    resolvePolyfillsShim(),
    nodeWebShims(),
    nodePolyfills({
      include: ["buffer"],
      globals: { Buffer: true, global: true, process: true },
    }),
  ],
  // packages/runtime's worker-script.ts uses top-level await
  // (`await configureBrowserLogging()`). Vite's default worker format is
  // IIFE which can't host TLA — emit ES workers instead so Rollup keeps it.
  // ponytail: top-level Vite config in v8, not nested under `build`.
  worker: { format: "es" },
  // The absolute path to the installed @rolldown/browser `dist/` dir, injected
  // into the page so the harness can publish the same-origin URL the
  // container's bundler uses to alias bare `rolldown` imports
  // (see src/main.ts and packages/wasm-registry/src/bundle.ts).
  define: {
    __rolldownBrowserDist: JSON.stringify(rolldownBrowserDist),
  },
  // rolldown/browser's WASI+threads binary needs SharedArrayBuffer, which
  // requires cross-origin isolation — without these headers it traps with
  // a bare "unreachable" WASM RuntimeError on every bundleEntry() call.
  server: {
    // The injected `__rolldownBrowserDist` path (see src/main.ts) points into
    // the pnpm store, outside the app root — allow Vite's `/@fs/` file-serving
    // to reach it so the container's bundler can import @rolldown/browser
    // same-origin.
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        "node_modules/@rolldown/browser/dist",
        rolldownBrowserDist,
      ],
    },
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
  build: {
    target: "esnext",
    rollupOptions: {
      external: [
        "typescript", // wasm-registry tsc tool + vite-server
        // rolldown/oxc are loaded locally in dev (see src/main.ts), but the
        // production `vite build` (unused by the actual refresh pipeline,
        // which only runs the dev server) still can't resolve oxc-transform's
        // browser.js — it references @oxc-transform/binding-wasm32-wasi, a
        // platform binding that's never installed. Keep both external here;
        // this option only affects `vite build`, not the dev server.
        "oxc-transform", // wasm-registry oxc-transform tool
        "@rolldown/browser", // wasm-registry rolldown/browser bundler
        "sass", // wasm-registry sass tool
        "@swc/wasm-web", // wasm-registry swc tool (WASM binary loaded via CDN)
      ],
    },
  },
  resolve: {
    alias: [
      // Object-form alias keys match by prefix (`node:stream` would also
      // rewrite `node:stream/promises`), so use exact-match RegExps and give
      // the one subpath actually imported (`node:stream/promises`) its own,
      // more specific entry ahead of it.
      { find: "node:stream/promises", replacement: streamPromisesShim },
      { find: /^node:events$/, replacement: `${shimsDir}events.js` },
      { find: /^node:net$/, replacement: requireFromNodeWebShims.resolve("unenv/node/net") },
      { find: /^node:path$/, replacement: `${shimsDir}path.js` },
      { find: /^node:stream$/, replacement: `${shimsDir}stream.js` },
      { find: /^node:async_hooks$/, replacement: `${shimsDir}async_hooks.js` },
      // Pre-bundled CJS deps (e.g. @yarnpkg/lockfile) require bare builtins
      // without the node: prefix. Vite's dep optimizer (esbuild) only consults
      // resolve.alias, not plugin resolveId hooks, so alias bare names too.
      { find: /^crypto$/, replacement: `${shimsDir}crypto.js` },
      { find: /^events$/, replacement: `${shimsDir}events.js` },
      { find: /^path$/, replacement: `${shimsDir}path.js` },
      { find: /^stream$/, replacement: `${shimsDir}stream.js` },
      { find: /^util$/, replacement: `${shimsDir}util.js` },
      { find: /^assert$/, replacement: `${shimsDir}assert.js` },
      { find: /^os$/, replacement: `${shimsDir}os.js` },
      { find: /^tty$/, replacement: `${shimsDir}tty.js` },
    ],
  },
  // RuntimeWorker uses `new Worker(new URL('./worker-script.ts', import.meta.url), …)`.
  // Excluding the package from pre-bundling keeps that URL pattern intact so Vite
  // can emit the worker as a separate chunk rather than inlining it. Same applies
  // to @rolldown/browser's own wasi-worker-browser.mjs and oxc-transform's wasm
  // loader — both are now served locally (see src/main.ts's __preferLocalBundler),
  // so pre-bundling them would break their internal `import.meta.url`-relative
  // asset/worker URLs.
  optimizeDeps: {
    exclude: [
      "bolojs",
      "oxc-transform",
      "@rolldown/browser",
      "typescript",
      "sass",
      "@swc/wasm-web",
    ],
    esbuildOptions: {
      plugins: [
        {
          name: "resolve-bare-builtins",
          setup(build) {
            const bare = ["crypto", "events", "path", "stream", "util", "assert", "os", "tty"];
            for (const name of bare) {
              build.onResolve({ filter: new RegExp(`^${name}$`) }, () => ({
                path: `${shimsDir}${name}.js`,
              }));
            }
          },
        },
      ],
    },
  },
});
