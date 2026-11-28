import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { defineConfig, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { nodeWebShims } from "@bolojs/node-web-shims/vite-plugin";

const requireFromApp = createRequire(import.meta.url);
// vite-plugin-node-polyfills@0.28.0 injects internal imports
// (`vite-plugin-node-polyfills/shims/buffer` etc.) that Rollup's commonjs
// plugin under Vite 6+ can't resolve (tries to open the path as a literal
// file). Pre-resolve them via a plugin hook that runs before commonjs.
const resolvePolyfillsShim = (): Plugin => ({
  name: "resolve-polyfills-shims",
  enforce: "pre",
  resolveId(source: string) {
    if (source.startsWith("vite-plugin-node-polyfills/shims/")) {
      const resolved = requireFromApp.resolve(source);
      const esm = resolved.replace(/\.cjs$/, ".js");
      return existsSync(esm) ? esm : resolved;
    }
    return null;
  },
});

export default defineConfig({
  plugins: [
    resolvePolyfillsShim(),
    nodeWebShims(),
    nodePolyfills({
      include: ["buffer"],
      globals: { Buffer: true, global: true, process: true },
    }),
  ],
  // @bolojs/runtime's worker-script.ts uses top-level await; emit ES workers.
  worker: { format: "es" },
  // Cross-origin isolation is required by both bolo (SharedArrayBuffer for
  // the WASM bundler) and WebContainers (SharedArrayBuffer for its kernel).
  // `credentialless` is used instead of `require-corp` so the harness can
  // still fetch cross-origin resources (npm tarballs, esm.sh) without CORP
  // headers on every response.
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
  build: {
    target: "esnext",
  },
  resolve: {
    alias: [
      // bolo's node-web-shims provides node:* bridges; the harness page
      // itself runs in the browser and imports them for its own code.
      { find: /^node:events$/, replacement: "@bolojs/node-web-shims/dist/events.js" },
      { find: /^node:path$/, replacement: "@bolojs/node-web-shims/dist/path.js" },
      { find: /^node:stream$/, replacement: "@bolojs/node-web-shims/dist/stream.js" },
      { find: /^node:async_hooks$/, replacement: "@bolojs/node-web-shims/dist/async_hooks.js" },
    ],
  },
  optimizeDeps: {
    // Keep @bolojs/runtime's worker URL pattern intact (see compat-harness).
    exclude: ["@bolojs/runtime", "@webcontainer/api", "almostnode"],
  },
});
