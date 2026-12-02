import type { VfsBus } from "@bolojs/fs";
import { transformScript } from "@bolojs/registry";
import { enrichMessage } from "@bolojs/log/error-hints";
import { cssModuleModule, plainCssModule } from "./css-modules.js";
import { addReactRefresh, hmrClientScript, reactRefreshPreamble } from "./hmr.js";
import { bundleNpmModule, canBundleNpmPackage, resolveNpmPackageEntry } from "./npm-module.js";

const TRANSFORMABLE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);
// ponytail: Vite's default extension try-order for extensionless imports.
const RESOLVE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".json"];

export interface BrowserViteServerOptions {
  readonly vfs: VfsBus;
  readonly root?: string;
  readonly hmrChannelName?: string;
  /** URL prefix this server is mounted at (e.g. `/__preview`), used to rewrite
   * root-relative `src`/`href` attributes in served HTML so they stay under
   * the prefix a proxy (service worker) is matching on. Empty by default. */
  readonly base?: string;
  /** React Refresh runtime module URL. Override to self-host or pin differently. */
  readonly reactRefreshUrl?: string;
}

interface TranspileResult {
  readonly transpileFile: (
    code: string,
    _compilerOptions?: unknown,
    fileName?: string,
  ) => Promise<string>;
}

interface ImportMap {
  readonly imports?: Record<string, string>;
}

const withEsmShDevCondition = (url: string): string => {
  if (!url.startsWith("https://esm.sh/") || /[?&]dev(?:=|&|$)/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}dev`;
};

const rewriteBareImports = (
  code: string,
  importMap: ImportMap,
  overrides: Readonly<Record<string, string>> = {},
): string => {
  const imports = importMap.imports ?? {};
  const resolve = (specifier: string): string => {
    if (specifier in overrides) return overrides[specifier];
    if (specifier in imports) return imports[specifier];
    for (const [key, target] of Object.entries(imports)) {
      if (key.endsWith("/") && specifier.startsWith(key)) {
        return target + specifier.slice(key.length);
      }
    }
    return specifier;
  };
  return code.replace(
    /(from\s*|import\s*\(\s*|import\s*)(["'])([^"']+)\2/g,
    (match, prefix: string, quote: string, specifier: string) => {
      if (/^(\.|\/|https?:|data:|node:)/.test(specifier)) return match;
      let resolved = resolve(specifier);
      if (
        specifier === "react" ||
        specifier === "react-dom" ||
        specifier.startsWith("react/") ||
        specifier.startsWith("react-dom/")
      ) {
        resolved = withEsmShDevCondition(resolved);
      }
      return resolved === specifier ? match : `${prefix}${quote}${resolved}${quote}`;
    },
  );
};

/**
 * Browsers cannot tell the server a request is a JS-side module import (the
 * Sec-Fetch-Dest header is not visible to the service worker), so mark
 * `import "./x.css"` specifiers the way Vite's import analysis does: append
 * `?import`, which makes the server answer with a style-injecting JS module.
 */
const rewriteCssImports = (code: string): string =>
  code.replace(/\b(import\s*|from\s*)(["'])([^"'\n]+\.css)\2/g, "$1$2$3?import$2");

const IMPORT_SPECIFIER_RE = /(from\s*|import\s*\(\s*|import\s*)(["'])([^"']+)\2/g;

const collectBareSpecifiers = (code: string): string[] => {
  const specifiers = new Set<string>();
  for (const match of code.matchAll(IMPORT_SPECIFIER_RE)) {
    const specifier = match[3];
    if (!/^(\.|\/|https?:|data:|node:)/.test(specifier)) specifiers.add(specifier);
  }
  return [...specifiers];
};

const DEFAULT_REACT_REFRESH_URL = "https://esm.sh/react-refresh@0.19.0";

export class BrowserViteServer {
  readonly hmrMode = "module" as const;
  private readonly vfs: VfsBus;
  private readonly root: string;
  private readonly base: string;
  private readonly channel: BroadcastChannel;
  private transpiler?: TranspileResult;
  private readonly reactRefreshUrl: string;
  private importMapCache: { map: ImportMap | null; at: number } | null = null;
  private readonly npmBundleCache = new Map<string, Promise<string>>();
  private readonly npmResolutionCache = new Map<string, Promise<string | null>>();

  constructor(options: BrowserViteServerOptions) {
    this.vfs = options.vfs;
    this.root = options.root ?? "/project";
    this.base = options.base?.replace(/\/$/, "") ?? "";
    this.channel = new BroadcastChannel(options.hmrChannelName ?? "vite-hmr");
    this.reactRefreshUrl = options.reactRefreshUrl ?? DEFAULT_REACT_REFRESH_URL;
  }

  async start(): Promise<void> {
    this.transpiler = {
      transpileFile: async (code, _compilerOptions, fileName) => {
        const ext = fileName?.endsWith(".tsx")
          ? ("tsx" as const)
          : fileName?.endsWith(".jsx")
            ? ("jsx" as const)
            : ("ts" as const);
        const { code: transformed } = await transformScript(code, { loader: ext });
        return transformed;
      },
    };
  }

  async stop(): Promise<void> {
    this.channel.close();
  }

  async _transformModule(filePath: string, code: string): Promise<string> {
    if (!this.transpiler) {
      throw new Error("BrowserViteServer not started. Call start() first.");
    }
    const transformed = await this.transpiler.transpileFile(code, undefined, filePath);
    const importMap = await this.importMap();
    const localModules = await this.localNpmModuleUrls(transformed);
    const withoutBareImports = importMap
      ? rewriteBareImports(transformed, importMap, localModules)
      : rewriteBareImports(transformed, {}, localModules);
    const withCssImports = rewriteCssImports(withoutBareImports);
    if (!/\.[jt]sx$/.test(filePath)) return withCssImports;
    const modulePath = filePath.startsWith(this.root) ? filePath.slice(this.root.length) : filePath;
    return addReactRefresh(withCssImports, modulePath);
  }

  private async importMap(): Promise<ImportMap | null> {
    const now = Date.now();
    if (this.importMapCache && now - this.importMapCache.at < 1000) {
      return this.importMapCache.map;
    }
    let map: ImportMap | null = null;
    try {
      const importMapPath = `${this.root}/importmap.json`;
      if (await this.vfs.exists(importMapPath)) {
        map = JSON.parse((await this.vfs.readFile(importMapPath)) as string) as ImportMap;
      }
    } catch {
      map = null;
    }
    this.importMapCache = { map, at: now };
    return map;
  }

  async transformRequest(url: string): Promise<Response> {
    const literalPath = this.resolveUrl(url);
    const filePath = await this.resolveExtension(literalPath);

    try {
      if (filePath === null) {
        return new Response(`Not found: ${literalPath}`, { status: 404 });
      }

      const raw = await this.vfs.readFile(filePath);
      const code = raw as string;
      const ext = this.getExtension(filePath);

      if (TRANSFORMABLE_EXTENSIONS.has(ext) && ext !== ".js") {
        const transformed = await this._transformModule(filePath, code);
        return new Response(transformed, {
          status: 200,
          headers: {
            "Content-Type": "application/javascript",
            "Cache-Control": "no-cache",
          },
        });
      }

      if (ext === ".css") {
        // Vite semantics: `import './styles.css'` (browser appends `?import`
        // to mark the JS-side fetch) returns a JS module that injects a
        // <style> tag. Direct `<link rel="stylesheet">` fetches still want
        // raw CSS so the stylesheet pipeline can parse it.
        // ponytail: full-reload HMR (broadcastHmr) already covers hot
        // updates; no import.meta.hot plumbing here yet.
        if (url.includes("?import")) {
          const module = filePath.endsWith(".module.css")
            ? cssModuleModule(code, filePath)
            : plainCssModule(code, filePath);
          return new Response(module, {
            status: 200,
            headers: {
              "Content-Type": "application/javascript",
              "Cache-Control": "no-cache",
            },
          });
        }
      }

      const contentType = this.getContentType(filePath);
      if (contentType === "application/javascript") {
        // Bare imports in plain .js entry files never go through the TS/JSX
        // transpiler. Resolve them here too so preview modules do not depend
        // on WebKit applying document importmaps inside SW-hosted iframes.
        const importMap = await this.importMap();
        const localModules = await this.localNpmModuleUrls(code);
        const rewritten = rewriteBareImports(code, importMap ?? {}, localModules);
        return new Response(rewritten, {
          status: 200,
          headers: {
            "Content-Type": contentType,
            "Cache-Control": "no-cache",
          },
        });
      }
      return new Response(code, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "no-cache",
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return new Response(enrichMessage(`Transform error: ${message}`), { status: 500 });
    }
  }

  private npmModuleUrl(specifier: string): string {
    return `${this.base}/_npm/${specifier}`;
  }

  private localNpmModuleUrl(specifier: string): Promise<string | null> {
    let cached = this.npmResolutionCache.get(specifier);
    if (!cached) {
      cached = (async () => {
        const resolution = await resolveNpmPackageEntry(this.vfs, this.root, specifier);
        if (!resolution || !canBundleNpmPackage(resolution.packageJson)) {
          // Installs can happen after the first transform; a negative result is
          // not stable enough to cache for the server's lifetime.
          this.npmResolutionCache.delete(specifier);
          return null;
        }
        return this.npmModuleUrl(specifier);
      })();
      this.npmResolutionCache.set(specifier, cached);
    }
    return cached;
  }

  private async localNpmModuleUrls(code: string): Promise<Record<string, string>> {
    const entries = await Promise.all(
      collectBareSpecifiers(code).map(async (specifier) => {
        if (
          specifier === "react" ||
          specifier === "react-dom" ||
          specifier.startsWith("react/") ||
          specifier.startsWith("react-dom/")
        ) {
          return null;
        }
        const url = await this.localNpmModuleUrl(specifier);
        return url ? ([specifier, url] as const) : null;
      }),
    );
    return Object.fromEntries(
      entries.filter((entry): entry is readonly [string, string] => entry !== null),
    );
  }

  private async serveNpmModule(specifier: string): Promise<Response> {
    const resolution = await resolveNpmPackageEntry(this.vfs, this.root, specifier);
    const version =
      resolution && typeof resolution.packageJson.version === "string"
        ? resolution.packageJson.version
        : "unknown";
    const cacheKey = `${specifier}@${version}`;
    let cached = this.npmBundleCache.get(cacheKey);
    if (!cached) {
      cached = bundleNpmModule(this.vfs, this.root, specifier);
      this.npmBundleCache.set(cacheKey, cached);
    }
    try {
      return new Response(await cached, {
        status: 200,
        headers: { "Content-Type": "application/javascript", "Cache-Control": "no-cache" },
      });
    } catch (err) {
      this.npmBundleCache.delete(cacheKey);
      const message = err instanceof Error ? err.message : String(err);
      return new Response(enrichMessage(`npm module error: ${message}`), {
        status: 500,
        headers: { "Content-Type": "text/plain" },
      });
    }
  }

  async transformIndexHtml(html: string): Promise<string> {
    if (this.base) {
      html = html.replace(/(\s(?:src|href)=")\/(?!\/)/g, `$1${this.base}/`);
    }

    try {
      const importMapPath = `${this.root}/importmap.json`;
      const exists = await this.vfs.exists(importMapPath);

      if (exists) {
        const raw = await this.vfs.readFile(importMapPath);
        const importMapJson = raw as string;

        JSON.parse(importMapJson);

        const scriptTag = `<script type="importmap">${importMapJson}</script>`;
        html = this.injectHmr(html, scriptTag);
        return html;
      }
    } catch {
      // importmap missing or invalid — HMR is still framework infrastructure.
    }

    return this.injectHmr(html);
  }

  private injectHmr(html: string, importMapTag = ""): string {
    const preamble = reactRefreshPreamble(this.reactRefreshUrl);
    const client = hmrClientScript(this.channel.name);
    const scripts = `${importMapTag}\n${preamble}\n${client}`;
    if (html.includes("</head>")) {
      return html.replace("</head>", `${scripts}\n</head>`);
    }
    if (html.includes("</body>")) {
      return html.replace("</body>", `${scripts}\n</body>`);
    }
    return `${scripts}\n${html}`;
  }

  async onFetch(url: string, _request: Request): Promise<Response> {
    const parsed = new URL(url);

    if (parsed.pathname === "/" || parsed.pathname === "/index.html") {
      const indexPath = `${this.root}/index.html`;
      const exists = await this.vfs.exists(indexPath);

      if (exists) {
        const raw = await this.vfs.readFile(indexPath);
        const html = raw as string;
        const injected = await this.transformIndexHtml(html);
        return new Response(injected, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }

      // No index.html yet — serving "/" through transformRequest would try to
      // read the root directory and 500 (EISDIR). A placeholder keeps the
      // preview pane alive until the user scaffolds an app.
      return new Response(
        `<!doctype html><html><body style="font-family:system-ui;background:#0a0a0a;color:#888;display:grid;place-items:center;height:100vh;margin:0"><p>No <code>index.html</code> yet — create one in <code>${this.root}</code> or run your dev server.</p></body></html>`,
        { status: 200, headers: { "Content-Type": "text/html" } },
      );
    }

    if (parsed.pathname.startsWith("/_npm/")) {
      return this.serveNpmModule(decodeURIComponent(parsed.pathname.slice("/_npm/".length)));
    }

    return this.transformRequest(url);
  }

  broadcastHmr(event: { type: string; path: string }): void {
    let path = event.path;
    if (path.startsWith(`${this.root}/`)) path = path.slice(this.root.length);
    if (!path.startsWith("/")) path = `/${path}`;
    this.channel.postMessage({ ...event, path, timestamp: Date.now() });
  }

  private resolveUrl(url: string): string {
    const parsed = new URL(url);
    let pathname = parsed.pathname;

    if (pathname.startsWith("/")) {
      pathname = pathname.slice(1);
    }

    if (pathname.startsWith(this.root)) {
      return pathname;
    }

    return `${this.root}/${pathname}`;
  }

  private async resolveExtension(literalPath: string): Promise<string | null> {
    if (await this.vfs.exists(literalPath)) return literalPath;
    // Skip extension try-loop when path already has one; saves exists() round-trips.
    if (this.getExtension(literalPath) !== "") return null;
    for (const ext of RESOLVE_EXTENSIONS) {
      if (await this.vfs.exists(literalPath + ext)) return literalPath + ext;
    }
    return null;
  }

  private getExtension(filePath: string): string {
    const dotIdx = filePath.lastIndexOf(".");
    if (dotIdx === -1) return "";
    const slashIdx = filePath.lastIndexOf("/");
    if (dotIdx < slashIdx) return "";
    return filePath.slice(dotIdx);
  }

  private getContentType(filePath: string): string {
    const ext = this.getExtension(filePath);
    const map: Record<string, string> = {
      ".html": "text/html",
      ".css": "text/css",
      ".js": "application/javascript",
      ".json": "application/json",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".gif": "image/gif",
      ".ico": "image/x-icon",
      ".woff": "font/woff",
      ".woff2": "font/woff2",
      ".txt": "text/plain",
    };
    return map[ext] ?? "application/octet-stream";
  }
}
