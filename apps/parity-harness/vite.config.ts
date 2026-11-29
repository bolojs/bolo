import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { nodeWebShims } from "@bolojs/node-web-shims/vite-plugin";

const shimsDir = fileURLToPath(new URL("../../packages/node-web-shims/dist/", import.meta.url));

const requireFromApp = createRequire(import.meta.url);
// just-bash's browser bundle does `import { sprintf } from "sprintf-js"` but
// sprintf-js is CJS-only and vite's dev optimizer can't prebundle it (it's a
// transitive dep of an excluded package). Serve a tiny ESM wrapper instead.
const sprintfJsEsm = (): Plugin => ({
  name: "sprintf-js-esm",
  enforce: "pre",
  resolveId(source: string) {
    return source === "sprintf-js" ? "\0sprintf-js-esm" : null;
  },
  load(id: string) {
    if (id !== "\0sprintf-js-esm") return null;
    // Wrap the CJS source in a tiny ESM shim: the module body assigns to
    // `exports`, so a local `exports`/`module` pair is enough.
    const cjs = requireFromApp.resolve("sprintf-js");
    const src = readFileSync(cjs, "utf8");
    return `const module = { exports: {} };
const exports = module.exports;
${src}
export const sprintf = module.exports.sprintf;
export const vsprintf = module.exports.vsprintf;
export default module.exports;
`;
  },
});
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
    sprintfJsEsm(),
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
      // just-bash's bash implementation calls crypto.getHashes() for its
      // checksum commands; the default polyfill lacks it.
      // Pre-bundled CJS deps (e.g. @yarnpkg/lockfile) require bare builtins
      // without the node: prefix; vite's dep optimizer only consults
      // resolve.alias, not plugin resolveId hooks, so alias bare names too.
      { find: /^node:crypto$/, replacement: `${shimsDir}crypto.js` },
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
  optimizeDeps: {
    // Keep @bolojs/runtime's worker URL pattern intact (see compat-harness).
    exclude: [
      "@bolojs/runtime",
      "@webcontainer/api",
      "almostnode",
      // rolldown/browser + oxc-transform are loaded same-origin from this
      // dev server (see __preferLocalBundler in src/main.ts); pre-bundling
      // them breaks their import.meta.url-relative worker/wasm URLs.
      "@rolldown/browser",
      "oxc-transform",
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
