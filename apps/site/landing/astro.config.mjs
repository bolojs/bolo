import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import react from "@astrojs/react";
import solid from "@astrojs/solid-js";
import {
  bolojsShimPlugins,
  bolojsAlias,
  bolojsOptimizeDeps,
  hostHeaders,
} from "@bolojs/vite-preset";
import Icons from "unplugin-icons/vite";
import { siteIcons } from "../shared/icons.mjs";

// The E2E suite drives this page on `astro dev`; production builds omit it.
const e2eHarness = {
  name: "bolo:e2e-harness",
  hooks: {
    "astro:config:setup": ({ command, injectRoute }) => {
      if (command === "dev") {
        injectRoute({ pattern: "/e2e", entrypoint: "./src/harness/e2e.astro" });
      }
    },
  },
};

export default defineConfig({
  site: process.env.SITE_DOMAIN ? `https://${process.env.SITE_DOMAIN}` : "https://bolojs.dev",
  integrations: [
    e2eHarness,
    react({ include: ["**/shared/components/**/*", "**/src/components/**/*"], exclude: ["**/demo/**/*", "**/subsites/**/*"] }),
    solid({ include: ["**/demo/**/*", "**/subsites/**/*"] }),
  ],
  server: {
    // The same header set the deployed `_headers` file carries, so dev and
    // production agree on cross-origin isolation.
    headers: hostHeaders,
  },
  vite: {
    worker: {
      // Library module workers (wasm-registry bundling worker) use top-level
      // await inside the WASI binding chain — only legal in ES module output.
      format: "es",
    },
    // Buffer/global injected per-module by the shim plugins collide across the Demo
    // island's hydration graph ("Identifier '__buffer_polyfill' has already been
    // declared"); Buffer is provided once instead via src/demo/client-globals.ts.
    plugins: [tailwindcss(), siteIcons(Icons), ...bolojsShimPlugins()],
    server: {
      headers: hostHeaders,
    },
    environments: {
      client: {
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
              manualChunks(id) {
                if (id.includes("quickjs-emscripten") || id.includes("@jitl/")) return "quickjs";
                if (id.includes("memfs")) return "memfs";
                if (id.includes("@bolojs/pm") || id.includes("@bolojs/lockfile")) return "npm";
              },
            },
          },
        },
      },
      ssr: {
        build: {
          target: "esnext",
        },
      },
    },
    resolve: {
      alias: bolojsAlias(),
    },
    optimizeDeps: bolojsOptimizeDeps(),
  },
});
