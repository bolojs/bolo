import type { VfsBus } from "@bolojs/fs";
import { enrichMessage } from "@bolojs/log/error-hints";
import { buildRouteManifest, matchRoute, type RouteManifest } from "./route-manifest.js";
import { compileModule, rewriteBareImports, cssImportModule, type ImportMap } from "./compile.js";
import { assembleDocument } from "./document.js";
import { runApiRoute } from "./api.js";
import { runGetStaticProps } from "./data.js";
import { createNextHmr, type NextHmr } from "./hmr.js";
import { NEXT_SHIMS } from "./shims.js";
import { resolveAppRoute, resolveAppRouteHandler, type AppRoute } from "./app-route-resolver.js";

export interface ModuleLoader {
  /** Import a compiled module. `servedPath` is the URL the module is (or will
   * be) served at under `base`; `code` is the compiled source. */
  load(servedPath: string, code: string): Promise<Record<string, unknown>>;
}

export interface NextDevServerOptions {
  readonly vfs: VfsBus;
  readonly root?: string;
  /** URL prefix this server is mounted at (e.g. `/__next`). */
  readonly base?: string;
  readonly hmrChannelName?: string;
  /** Pluggable ESM executor for getStaticProps/API routes. Defaults to a
   * dynamic import of the served URL in the browser, or a data: URL import
   * outside it. Inject a worker-side executor to run data code off-thread. */
  readonly moduleLoader?: ModuleLoader;
}

const GET_STATIC_PROPS_RE =
  /export\s+(?:async\s+)?(?:function|const)\s+getStaticProps|export\s*\{[^}]*\bgetStaticProps\b/;

const dynamicImport = new Function("specifier", "return import(specifier)") as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const defaultModuleLoader = (): ModuleLoader => ({
  load: (servedPath, code) => {
    if (typeof document !== "undefined" && typeof location !== "undefined") {
      return dynamicImport(new URL(servedPath, location.origin).href);
    }
    const dataUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(code)}`;
    return dynamicImport(dataUrl);
  },
});

const STATIC_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".map": "application/json",
};

const PAGE_RESOLVE_EXTENSIONS = [".tsx", ".jsx", ".ts", ".js"];

export class NextDevServer {
  private readonly vfs: VfsBus;
  private readonly root: string;
  private readonly base: string;
  private readonly loader: ModuleLoader;
  private readonly hmr: NextHmr;
  private readonly hmrChannelName: string;
  private manifestCache: { manifest: RouteManifest; at: number } | null = null;
  private importMapCache: { map: ImportMap | null; at: number } | null = null;

  constructor(options: NextDevServerOptions) {
    this.vfs = options.vfs;
    this.root = options.root ?? "/project";
    this.base = options.base?.replace(/\/$/, "") ?? "/__next";
    this.loader = options.moduleLoader ?? defaultModuleLoader();
    this.hmrChannelName = options.hmrChannelName ?? "next-hmr";
    this.hmr = createNextHmr(this.hmrChannelName);
  }

  async start(): Promise<void> {}

  async stop(): Promise<void> {
    this.hmr.close();
  }

  handleHmr(path: string): void {
    this.hmr.broadcast({ type: "full-reload", path });
  }

  broadcastHmr(event: { type: string; path?: string }): void {
    if (event.type === "full-reload") {
      this.hmr.broadcast({ type: "full-reload", path: event.path });
    }
  }

  /** Compile a pages/ source file and return browser-ready ESM. */
  async compilePage(filePath: string): Promise<string> {
    const raw = await this.vfs.readFile(filePath);
    const { code } = await compileModule(raw as string, filePath, `${this.base}/_bolo/shims`);
    return code;
  }

  async onFetch(url: string, request: Request): Promise<Response | null> {
    const parsed = new URL(url);
    const pathname = parsed.pathname;
    if (!pathname.startsWith(`${this.base}/`) && pathname !== this.base) {
      return null;
    }
    const subPath = pathname.slice(this.base.length) || "/";

    try {
      if (subPath.startsWith("/_bolo/shims/")) {
        return this.serveShim(subPath.slice("/_bolo/shims/".length));
      }
      if (subPath.startsWith("/_bolo/entry")) {
        return this.serveEntry(parsed.searchParams);
      }
      if (subPath.startsWith("/_bolo/app-entry")) {
        return this.serveAppEntry(parsed.searchParams);
      }
      if (subPath.startsWith("/_bolo/module")) {
        return this.serveModule(parsed.searchParams);
      }
      if (subPath.startsWith("/_pages/")) {
        return this.serveCompiledPage(
          subPath.slice("/_pages/".length),
          parsed.searchParams.has("exec"),
        );
      }
      if (this.looksLikeFile(subPath)) {
        return this.serveStatic(subPath, parsed.searchParams.has("import"));
      }
      return this.serveRoute(subPath, request);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return new Response(enrichMessage(`NextDevServer error: ${message}`), {
        status: 500,
        headers: { "Content-Type": "text/plain" },
      });
    }
  }

  private serveShim(name: string): Response {
    const source = NEXT_SHIMS[name.replace(/\.js$/, "")];
    if (!source) {
      return new Response(`Unknown next shim: ${name}`, { status: 404 });
    }
    return jsResponse(source);
  }

  private async manifest(): Promise<RouteManifest> {
    const now = Date.now();
    if (this.manifestCache && now - this.manifestCache.at < 1000) {
      return this.manifestCache.manifest;
    }
    const manifest = await buildRouteManifest(this.vfs, this.root);
    this.manifestCache = { manifest, at: now };
    return manifest;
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

  /** Code prepared for server-side execution (getStaticProps, API routes):
   * bare imports resolved through the project importmap, since the executing
   * page context has no importmap of its own. */
  private async executableCode(code: string): Promise<string> {
    const importMap = await this.importMap();
    return importMap ? rewriteBareImports(code, importMap) : code;
  }

  private async serveCompiledPage(rel: string, _exec = false): Promise<Response> {
    const relNoExt = rel.replace(/\.js$/, "");
    for (const ext of PAGE_RESOLVE_EXTENSIONS) {
      const filePath = `${this.root}/pages/${relNoExt}${ext}`;
      if (await this.vfs.exists(filePath)) {
        let code = await this.compilePage(filePath);
        // Resolve bare imports through the project importmap for both browser
        // and host execution. Chrome can use the document importmap, but
        // WebKit's service-worker-hosted iframe path does not reliably apply
        // it; server-side rewriting keeps module resolution deterministic.
        code = await this.executableCode(code);
        return jsResponse(code);
      }
    }
    return new Response(`No page module: ${rel}`, { status: 404 });
  }

  private async serveStatic(subPath: string, asCssImport = false): Promise<Response> {
    for (const candidate of [`${this.root}/public${subPath}`, `${this.root}${subPath}`]) {
      if (await this.vfs.exists(candidate)) {
        const raw = await this.vfs.readFile(candidate);
        const ext = this.getExtension(candidate);
        if (asCssImport && ext === ".css") {
          return jsResponse(cssImportModule(raw as string));
        }
        return new Response(raw as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": STATIC_CONTENT_TYPES[ext] ?? "application/octet-stream",
            "Cache-Control": "no-cache",
          },
        });
      }
    }
    return new Response(`Not found: ${subPath}`, { status: 404 });
  }

  private async serveRoute(subPath: string, request: Request): Promise<Response> {
    const manifest = await this.manifest();
    const pathname = subPath === "/" ? "/" : subPath.replace(/\/$/, "");
    const apiMatch = matchRoute(manifest, pathname, "api");
    if (apiMatch) {
      return this.serveApiRoute(apiMatch.route.filePath, pathname, apiMatch.params, request);
    }
    const appHandler = await resolveAppRouteHandler(this.vfs, this.root, pathname);
    if (appHandler) {
      return this.serveAppRouteHandler(appHandler.filePath, pathname, appHandler.params, request);
    }
    const appMatch = await resolveAppRoute(this.vfs, this.root, pathname);
    if (appMatch) {
      return this.serveAppRoute(appMatch, pathname);
    }
    const pageMatch = matchRoute(manifest, pathname, "page");
    if (pageMatch) {
      return this.servePage(pageMatch.route.filePath, pathname, pageMatch.params);
    }
    return new Response(`404: no route for ${pathname}`, {
      status: 404,
      headers: { "Content-Type": "text/plain" },
    });
  }

  private async serveAppRouteHandler(
    filePath: string,
    pathname: string,
    params: Record<string, string | string[]>,
    request: Request,
  ): Promise<Response> {
    const code = await this.compilePage(filePath);
    const mod = await this.loader.load(
      `${this.moduleUrl(filePath)}&exec=1`,
      await this.executableCode(code),
    );
    const handler = mod[request.method] ?? mod.default;
    if (typeof handler !== "function") {
      return new Response(`Method ${request.method} is not exported by ${pathname}`, {
        status: 405,
        headers: { "Content-Type": "text/plain", Allow: "GET" },
      });
    }
    try {
      const result = await handler(request, { params });
      if (result instanceof Response) return result;
      if (result !== undefined) {
        return Response.json(result);
      }
      return new Response(null, { status: 204 });
    } catch (err) {
      return new Response(
        enrichMessage(
          `App route handler failed for ${pathname}: ${err instanceof Error ? err.message : String(err)}`,
        ),
        { status: 500, headers: { "Content-Type": "text/plain" } },
      );
    }
  }

  private async serveApiRoute(
    filePath: string,
    pathname: string,
    params: Record<string, string | string[]>,
    request: Request,
  ): Promise<Response> {
    const code = await this.compilePage(filePath);
    const mod = await this.loader.load(
      `${this.base}/_pages${this.pagesRel(filePath)}.js?exec=1`,
      await this.executableCode(code),
    );
    const result = await runApiRoute({
      request,
      pathname,
      params,
      handler: mod.default,
    });
    const headers = new Headers(result.headers);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "text/plain");
    }
    return new Response(result.body, { status: result.status, headers });
  }

  private async servePage(
    filePath: string,
    pathname: string,
    params: Record<string, string | string[]>,
  ): Promise<Response> {
    const manifest = await this.manifest();
    const raw = await this.vfs.readFile(filePath);
    const code = await this.compilePage(filePath);
    let pageProps: unknown = {};
    try {
      // Only execute the module server-side when it actually exports
      // getStaticProps; plain pages are rendered entirely client-side.
      if (GET_STATIC_PROPS_RE.test(raw as string)) {
        const mod = await this.loader.load(
          `${this.base}/_pages${this.pagesRel(filePath)}.js?exec=1`,
          await this.executableCode(code),
        );
        if (typeof mod.getStaticProps === "function") {
          const result = await runGetStaticProps(mod, { params });
          pageProps = result.props;
        }
      }
    } catch (err) {
      return new Response(
        enrichMessage(
          `getStaticProps failed for ${pathname}: ${err instanceof Error ? err.message : String(err)}`,
        ),
        { status: 500, headers: { "Content-Type": "text/plain" } },
      );
    }

    const pageUrl = `${this.base}/_pages${this.pagesRel(filePath)}.js`;
    const entryParams = new URLSearchParams({ page: pageUrl });
    if (manifest.appFilePath) {
      entryParams.set("app", `${this.base}/_pages${this.pagesRel(manifest.appFilePath)}.js`);
    }
    if (manifest.errorFilePath) {
      entryParams.set("error", `${this.base}/_pages${this.pagesRel(manifest.errorFilePath)}.js`);
    }
    // Slashes are legal in a query string; keeping them raw makes the
    // generated import readable and debuggable.
    const entryUrl = `${this.base}/_bolo/entry?${decodeURIComponent(entryParams.toString())}`;

    let importMapJson: string | null = null;
    try {
      if (await this.vfs.exists(`${this.root}/importmap.json`)) {
        importMapJson = (await this.vfs.readFile(`${this.root}/importmap.json`)) as string;
      }
    } catch {
      importMapJson = null;
    }

    const html = assembleDocument({
      pathname,
      pageProps,
      entryUrl,
      importMapJson,
      hmrChannelName: this.hmrChannelName,
    });
    return new Response(html, {
      status: 200,
      headers: { "Content-Type": "text/html", "Cache-Control": "no-cache" },
    });
  }

  private moduleUrl(filePath: string): string {
    return `${this.base}/_bolo/module?file=${encodeURIComponent(filePath)}`;
  }

  private async serveModule(searchParams: URLSearchParams): Promise<Response> {
    const filePath = searchParams.get("file");
    if (!filePath || !filePath.startsWith(`${this.root}/`)) {
      return new Response("module requires a root-contained ?file=", { status: 400 });
    }
    if (!(await this.vfs.exists(filePath))) {
      return new Response(`No module: ${filePath}`, { status: 404 });
    }
    const code = await this.compilePage(filePath);
    return jsResponse(await this.executableCode(code));
  }

  private async serveAppRoute(route: AppRoute, pathname: string): Promise<Response> {
    const entryParams = new URLSearchParams({
      page: this.moduleUrl(route.page),
      params: JSON.stringify(route.params),
    });
    for (const layout of route.layouts) {
      entryParams.append("layout", this.moduleUrl(layout));
    }
    const entryUrl = `${this.base}/_bolo/app-entry?${entryParams.toString()}`;

    let importMapJson: string | null = null;
    try {
      if (await this.vfs.exists(`${this.root}/importmap.json`)) {
        importMapJson = (await this.vfs.readFile(`${this.root}/importmap.json`)) as string;
      }
    } catch {
      importMapJson = null;
    }

    const html = assembleDocument({
      pathname,
      pageProps: {},
      entryUrl,
      importMapJson,
      hmrChannelName: this.hmrChannelName,
    });
    return new Response(html, {
      status: 200,
      headers: { "Content-Type": "text/html", "Cache-Control": "no-cache" },
    });
  }

  /** Serve the generated browser entry that nests App Router layouts around a page.
   * This is client-rendered React compatibility, not server-component rendering:
   * async server components, streaming, metadata, parallel/intercepting routes,
   * and server actions remain outside the current lane. */
  private async serveAppEntry(searchParams: URLSearchParams): Promise<Response> {
    const pageUrl = searchParams.get("page");
    if (!pageUrl) return new Response("app entry requires ?page=", { status: 400 });
    let params: unknown = {};
    try {
      params = JSON.parse(searchParams.get("params") ?? "{}");
    } catch {
      params = {};
    }
    const layoutUrls = searchParams.getAll("layout");
    const layoutImports = layoutUrls
      .map((url, index) => `import Layout${index} from ${JSON.stringify(url)};`)
      .join("\n");
    const layoutNames = layoutUrls.map((_, index) => `Layout${index}`).join(", ");
    const source = `import { createElement as __createElement } from "react";
import { createRoot } from "react-dom/client";
import { setBoloRouterState } from ${JSON.stringify(`${this.base}/_bolo/shims/router.js`)};
${layoutImports}
import Page from ${JSON.stringify(pageUrl)};

export async function boot(pathname) {
  setBoloRouterState({ pathname, asPath: pathname, query: {}, params: ${JSON.stringify(params)} });
  const params = ${JSON.stringify(params)};
  let element = __createElement(Page, { params });
  for (const Layout of [${layoutNames}].reverse()) {
    element = __createElement(Layout, { params, children: element });
  }
  createRoot(document.getElementById("__next")).render(element);
}
`;
    const importMap = await this.importMap();
    return jsResponse(importMap ? rewriteBareImports(source, importMap) : source);
  }

  /** Serve the generated browser entry that mounts `_app` + the page. */
  private async serveEntry(searchParams: URLSearchParams): Promise<Response> {
    const pageUrl = searchParams.get("page");
    if (!pageUrl) {
      return new Response("entry requires ?page=", { status: 400 });
    }
    const appUrl = searchParams.get("app");
    const appImport = appUrl
      ? `import App from ${JSON.stringify(appUrl)};`
      : `const App = ({ Component, pageProps }) =>
           __createElement(Component, pageProps ?? {});`;
    const source = `import { createElement as __createElement } from "react";
import { createRoot } from "react-dom/client";
import { setBoloRouterState } from ${JSON.stringify(`${this.base}/_bolo/shims/router.js`)};
${appImport}
import Page from ${JSON.stringify(pageUrl)};

export async function boot(pathname, pageProps) {
  setBoloRouterState({ pathname, asPath: pathname, query: {}, params: {} });
  const root = createRoot(document.getElementById("__next"));
  root.render(__createElement(App, { Component: Page, pageProps: pageProps ?? {} }));
}
`;
    // WebKit does not consistently apply document importmaps inside the
    // service-worker-hosted preview iframe. Resolve bare imports into the same
    // URLs server-side as well; the importmap remains in the document as a
    // progressive/fallback resolution path.
    const importMap = await this.importMap();
    return jsResponse(importMap ? rewriteBareImports(source, importMap) : source);
  }

  /** pages/-relative URL path of a source file: `/home/web/pages/a/[id].tsx`
   * -> `/a/[id]` (extension is re-added by callers). */
  private pagesRel(filePath: string): string {
    const rel = filePath.slice(`${this.root}/pages`.length);
    return rel.replace(/\.[^./\\]+$/, "");
  }

  private looksLikeFile(subPath: string): boolean {
    return /\.[a-z0-9]+$/i.test(subPath) && !subPath.startsWith("/_bolo/");
  }

  private getExtension(filePath: string): string {
    const dotIdx = filePath.lastIndexOf(".");
    if (dotIdx === -1) return "";
    const slashIdx = filePath.lastIndexOf("/");
    if (dotIdx < slashIdx) return "";
    return filePath.slice(dotIdx);
  }
}

const jsResponse = (code: string): Response =>
  new Response(code, {
    status: 200,
    headers: { "Content-Type": "application/javascript", "Cache-Control": "no-cache" },
  });
