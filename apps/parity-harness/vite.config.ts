import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { nodeWebShims } from "@bolojs/node-web-shims/vite-plugin";

export default defineConfig({
  plugins: [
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
