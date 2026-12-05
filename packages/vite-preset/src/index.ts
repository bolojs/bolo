import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin, UserConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { nodeWebShims } from "@bolojs/node-web-shims/vite-plugin";
import { bolojsHostConfigPlugin, hostHeaders } from "./host-config.js";

const requireFromPreset = createRequire(import.meta.url);

// Resolve node-web-shims' own dist/ and its unenv dependency by package name
// rather than by relative path depth, so this works from any consumer's
// location in the workspace (not just apps/site/landing's original nesting).
const nodeWebShimsPkgPath = requireFromPreset.resolve("@bolojs/node-web-shims/package.json");
const shimsDir = nodeWebShimsPkgPath.replace(/package\.json$/, "dist/");
const requireFromNodeWebShims = createRequire(nodeWebShimsPkgPath);
const streamPromisesShim = requireFromNodeWebShims.resolve("unenv/node/stream/promises");

const requireFromApp = createRequire(import.meta.url);
const resolvePolyfillsShim = (): Plugin => ({
  name: "resolve-polyfills-shims",
  enforce: "pre",
  resolveId(source) {
    if (source.startsWith("vite-plugin-node-polyfills/shims/")) {
      const resolved = requireFromApp.resolve(source);
      const esm = resolved.replace(/\.cjs$/, ".js");
      return existsSync(esm) ? esm : resolved;
    }
    return null;
  },
});

// Consumer-side equivalent of the repo's pnpm patches for
// @oxc-transform/binding-wasm32-wasi and @rolldown/browser (patchedDependencies
// do not travel with published packages). The napi async-work pool workers die
// opaquely in cross-origin module-worker contexts, so async napi calls hang;
// pool size 0 selects emnapi's supported single-thread path.
const WASI_BROWSER_ID =
  /[\\/](?:@oxc-transform[\\/]binding-wasm32-wasi[\\/]transform\.wasi-browser\.js|@rolldown[\\/]browser[\\/]dist[\\/]rolldown-binding\.wasi-browser\.js)(?:\?.*)?$/;

/** Returns source with the napi async pool disabled, or null if `id` is not a WASI browser binding or has no pool setting. */
export const patchWasiAsyncPool = (id: string, code: string): string | null => {
  if (!WASI_BROWSER_ID.test(id) || !/asyncWorkPoolSize:\s*[1-9]\d*/.test(code)) return null;
  return code.replace(/asyncWorkPoolSize:\s*[1-9]\d*/, "asyncWorkPoolSize: 0");
};

const wasiAsyncPoolPlugin = (): Plugin => ({
  name: "bolojs:wasi-async-pool",
  enforce: "pre",
  transform(code, id) {
    const patched = patchWasiAsyncPool(id, code);
    return patched === null ? null : { code: patched, map: null };
  },
});

export {
  coopCoepHeaders,
  corpHeader,
  hostHeaders,
  hostHeadersFile,
  classicSwScript,
  resolveClassicSwPath,
  bolojsHostConfigPlugin,
} from "./host-config.js";
export type { BolojsHostConfigOptions } from "./host-config.js";
const BARE_BUILTINS = ["crypto", "events", "path", "stream", "util", "assert", "os", "tty"];

/**
 * Vite plugins that alias Node builtins to browser-compatible shims for any
 * consumer of `bolojs`. Combines the package's own shim-resolution
 * plugin with `vite-plugin-node-polyfills` for `Buffer`/`process` globals.
 *
 * `Buffer` is deliberately excluded from `globals` here — installing it
 * per-module collides when the same module graph is hydrated more than once
 * on a page (`Identifier '__buffer_polyfill' has already been declared`).
 * Install it once yourself via a `globalThis.Buffer = ...` shim imported
 * before any other module (see
 * `apps/site/landing/src/demo/client-globals.ts`).
 */
export function bolojsShimPlugins(): Plugin[] {
  return [
    resolvePolyfillsShim(),
    wasiAsyncPoolPlugin(),
    nodeWebShims(),
    ...nodePolyfills({
      include: ["buffer"],
      globals: { Buffer: false, global: false, process: true },
    }),
  ];
}

/** `resolve.alias` entries backing the shim plugins above for bare/`node:` specifiers. */
export function bolojsAlias(): Array<{ find: string | RegExp; replacement: string }> {
  const shim = (name: string) => `${shimsDir}${name}.js`;
  return [
    { find: "node:stream/promises", replacement: streamPromisesShim },
    { find: /^node:events$/, replacement: shim("events") },
    { find: /^node:net$/, replacement: requireFromNodeWebShims.resolve("unenv/node/net") },
    { find: /^node:path$/, replacement: shim("path") },
    { find: /^node:stream$/, replacement: shim("stream") },
    { find: /^node:async_hooks$/, replacement: shim("async_hooks") },
    ...BARE_BUILTINS.map((name) => ({ find: new RegExp(`^${name}$`), replacement: shim(name) })),
  ];
}

/** `optimizeDeps` config so esbuild's dependency pre-bundling scan also resolves bare builtins to shims. */
export function bolojsOptimizeDeps(): UserConfig["optimizeDeps"] {
  return {
    exclude: [
      "@bolojs/runtime",
      "@rolldown/browser",
      "oxc-transform",
      "@oxc-transform/binding-wasm32-wasi",
    ],
    esbuildOptions: {
      plugins: [
        {
          name: "resolve-bare-builtins",
          setup(build) {
            for (const name of BARE_BUILTINS) {
              build.onResolve({ filter: new RegExp(`^${name}$`) }, () => ({
                path: `${shimsDir}${name}.js`,
              }));
            }
          },
        },
      ],
    },
  };
}

/**
 * Full Vite config fragment for consumers of `bolojs`: the shim
 * plugins, `resolve.alias`, `optimizeDeps`, cross-origin-isolation dev
 * headers, the service worker + `_headers` host config, and the
 * `build.rollupOptions` exclusions/chunking those shims need at build time.
 * Spread this into your own `defineConfig({ ... })` (arrays/objects merge
 * shallowly — merge `plugins` yourself if you have your own).
 */
export function bolojsPreset(): UserConfig {
  return {
    worker: {
      // Library module workers (the wasm-registry bundling worker) reach
      // top-level await through the WASI binding chain — illegal in vite's
      // default iife worker output, so consumers need ES module workers.
      format: "es",
    },
    plugins: [...bolojsShimPlugins(), bolojsHostConfigPlugin()],
    server: {
      // The dev server sends the same header set the emitted `_headers`
      // file asks a static host for, so dev and production agree on what
      // "cross-origin isolated" means.
      headers: hostHeaders,
    },
    preview: {
      headers: hostHeaders,
    },
    resolve: {
      alias: bolojsAlias(),
    },
    optimizeDeps: bolojsOptimizeDeps(),
    build: {
      target: "esnext",
      rollupOptions: {
        external: [
          "typescript",
          "oxc-transform",
          "@oxc-transform/binding-wasm32-wasi",
          "@oxc-transform/binding",
          "sass",
          "@swc/wasm-web",
        ],
        output: {
          manualChunks(id: string) {
            if (id.includes("quickjs-emscripten") || id.includes("@jitl/")) return "quickjs";
            if (id.includes("memfs")) return "memfs";
            if (id.includes("@bolojs/pm") || id.includes("@bolojs/lockfile")) return "npm";
          },
        },
      },
    },
  };
}
