import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

/**
 * Cross-Origin-Opener-Policy / Cross-Origin-Embedder-Policy headers required
 * for cross-origin isolation (SharedArrayBuffer, the sw-sandbox worker
 * bridge). Apply to both the dev server and any static host serving the
 * build output.
 *
 * COEP is `require-corp`, not `credentialless`: WebKit never implemented the
 * `credentialless` extension, so a document served with it is only isolated
 * in Chromium. Without isolation Safari hides SharedArrayBuffer, and the
 * emnapi worker boot fails with DataCloneError ("The object can not be
 * cloned") because wasm memory cannot be posted across workers. The stricter
 * value is honored by Safari 15.2+ and every Chromium.
 */
export const coopCoepHeaders: Record<string, string> = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

/**
 * `Cross-Origin-Resource-Policy: same-origin` keeps same-origin sub-resource
 * fetches (worker scripts included) loadable under a cross-origin-isolated
 * document. It travels with the COOP/COEP pair on every response.
 */
export const corpHeader: Record<string, string> = {
  "Cross-Origin-Resource-Policy": "same-origin",
};

/**
 * The full header set a bolo app needs in production: the COOP/COEP pair
 * plus CORP. This is the single source of truth for the values emitted into
 * the `_headers` file, so a static host and the dev server cannot drift.
 */
export const hostHeaders: Record<string, string> = { ...coopCoepHeaders, ...corpHeader };

/**
 * Renders the `_headers` file body (Cloudflare Pages / Netlify format) for a
 * static host serving a bolo app. One `/*` block applies the cross-origin
 * isolation headers to every response, which is what the runtime needs:
 * the headers must be present on the document *and* on the sub-resources it
 * loads (worker scripts, WASM binaries).
 */
export const hostHeadersFile = (headers: Record<string, string> = hostHeaders): string => {
  const lines = Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`);
  return `/*\n${lines.join("\n")}\n`;
};

const requireFromPreset = createRequire(import.meta.url);

/**
 * Resolves the classic (non-module) service worker script built from
 * `packages/sw-sandbox/src/sw.ts`. That artifact is the single SW generation
 * path in the repo: `packages/sw-sandbox/scripts/build-classic-sw.mjs`
 * transpiles the protocol source and appends `initSW(self)`, so the emitted
 * file registers itself when the browser loads it as a classic worker.
 */
export const resolveClassicSwPath = (): string => {
  const sandboxPkgPath = requireFromPreset.resolve("@bolojs/sandbox/package.json");
  return join(dirname(sandboxPkgPath), "dist", "sw-classic.js");
};

/**
 * The classic service worker script served at the app root. A deployed bolo
 * app needs `sw.js` at a stable URL: the browser refuses a worker script
 * served with a non-JavaScript MIME type, and the runtime's default
 * `swPath` ("/sw.js") must resolve to real JavaScript, not the host's HTML
 * fallback.
 */
export const classicSwScript = (): string => {
  const path = resolveClassicSwPath();
  if (!existsSync(path)) {
    throw new Error(
      `@bolojs/sandbox is not built: ${path} is missing. Run \`pnpm build\` in packages/sw-sandbox.`,
    );
  }
  return readFileSync(path, "utf8");
};

/** Options for the service worker / host config plugin. */
export interface BolojsHostConfigOptions {
  /**
   * Path the service worker is served at. Must be an absolute URL path
   * ("/sw.js" by default) so the worker can claim the app origin.
   */
  swPath?: string;
  /** Emit `sw.js` (default: true). */
  serviceWorker?: boolean;
  /** Emit the `_headers` file (default: true). */
  headersFile?: boolean;
  /** Header set written to `_headers` and served in dev (default: `hostHeaders`). */
  headers?: Record<string, string>;
}

/**
 * Vite plugin that ships the two things a deployed bolo app needs and the
 * dev server fakes today: the classic service worker at the app root
 * (`sw.js`) and the cross-origin isolation headers (`_headers`).
 *
 * In dev the worker is served from memory by a middleware (so `/sw.js`
 * never 404s into the HTML fallback) and the headers are applied through
 * `server.headers`; at build time both are emitted into the output
 * directory.
 */
export const bolojsHostConfigPlugin = (options: BolojsHostConfigOptions = {}): Plugin => {
  const swPath = options.swPath ?? "/sw.js";
  const withServiceWorker = options.serviceWorker !== false;
  const withHeadersFile = options.headersFile !== false;
  const headers = options.headers ?? hostHeaders;
  const swFileName = swPath.replace(/^\/+/, "");
  let script: string | null = null;
  const loadScript = (): string => {
    script ??= classicSwScript();
    return script;
  };
  return {
    name: "bolojs:host-config",
    configureServer(server) {
      if (!withServiceWorker) return;
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        if (url !== swPath) {
          next();
          return;
        }
        const publicCopy = join(server.config.publicDir, swFileName);
        if (existsSync(publicCopy)) {
          next();
          return;
        }
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        res.end(loadScript());
      });
    },
    generateBundle() {
      if (withServiceWorker) {
        this.emitFile({ type: "asset", fileName: swFileName, source: loadScript() });
      }
      if (withHeadersFile) {
        this.emitFile({ type: "asset", fileName: "_headers", source: hostHeadersFile(headers) });
      }
    },
  };
};
