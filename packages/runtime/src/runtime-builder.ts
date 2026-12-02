import type { BootOptions } from "./container-types.js";
import { BrowserContainer, type BrowserContainerDeps } from "./container.js";
import { VfsBus } from "@bolojs/fs";
import { SWSandbox } from "@bolojs/sandbox";
import { PackageManager } from "@bolojs/pm";
import { RuntimeWorker } from "./runtime-worker.js";
import { ReplService } from "./repl-service.js";
import { IframeSandbox } from "./iframe-sandbox.js";
import type { SandboxBackend } from "./sandbox-backend.js";
import type { PreviewDevServer, PreviewServerRegistration } from "./preview-server.js";
import { supportsSnapshots } from "./sandbox-backend.js";
import { validateCheckpoint } from "./checkpoint.js";
import { ShellService, type ShellServiceDeps } from "./shell-service.js";
import { createFileSystem } from "./fs-adapter.js";
import { createEventEmitter } from "./events.js";
import { createMount } from "./mount.js";
import { createExport } from "./export.js";
import { installNavigatorUserAgent } from "@bolojs/node-web-shims";
import { BrowserViteServer } from "@bolojs/vite-server";
import { NextDevServer } from "@bolojs/next-server";
import { createSyncServer } from "./sync-channel.js";
import { createCuratedWasmRegistry } from "@bolojs/registry/curated-tools";

declare global {
  // eslint-disable-next-line no-var
  var __vfsBus: VfsBus | undefined;
  // eslint-disable-next-line no-var
  var __sandbox: SWSandbox | undefined;
}

export class RuntimeBuilder {
  constructor(protected options: BootOptions) {}

  protected createVfs(): VfsBus {
    return this.options.vfsFactory?.() ?? new VfsBus();
  }

  protected async createSandbox(): Promise<SWSandbox> {
    const origin = globalThis.location?.origin ?? "https://sandbox.local/";
    try {
      return await SWSandbox.create({ origin, swPath: this.options.swPath ?? "/sw.js" });
    } catch {
      return {
        onFetch: () => {},
        onSyncRequest: () => {},
        setPolicyRegistry: () => {},
        scope: "/",
      } as unknown as SWSandbox;
    }
  }

  protected createIframeSandbox(vfs: VfsBus): IframeSandbox {
    return new IframeSandbox(vfs, this.options.workdirName ?? "/home/web");
  }

  protected createRuntimeWorker(vfs: VfsBus, sandbox: SWSandbox): RuntimeWorker {
    return new RuntimeWorker(vfs, sandbox);
  }

  protected createReplService(vfs: VfsBus, worker: RuntimeWorker): ReplService {
    return new ReplService({ vfs, runtimeWorker: worker });
  }

  protected createPackageManager(vfs: VfsBus): PackageManager {
    return new PackageManager({ vfs, cwd: this.options.workdirName ?? "/home/web" });
  }

  protected createShellService(deps: ShellServiceDeps): ShellService {
    return this.options.shellService ?? new ShellService(deps);
  }

  protected createViteServer(vfs: VfsBus, scope = "/"): BrowserViteServer | undefined {
    return new BrowserViteServer({
      vfs,
      root: this.options.workdirName ?? "/home/web",
      base: `${scope}__preview/`,
    });
  }

  protected createNextServer(vfs: VfsBus, scope = "/"): NextDevServer | undefined {
    return new NextDevServer({
      vfs,
      root: this.options.workdirName ?? "/home/web",
      base: `${scope}__next`,
    });
  }

  protected createPreviewServerRegistrations(
    vfs: VfsBus,
    scope: string,
  ): PreviewServerRegistration[] {
    if (this.options.previewServers) return this.options.previewServers;

    const registrations: PreviewServerRegistration[] = [];
    const viteServer = this.createViteServer(vfs, scope);
    if (viteServer) {
      registrations.push({
        name: "vite",
        port: 3000,
        path: "__preview",
        stripPrefix: true,
        ignoreHmr: (path) => path.endsWith("importmap.json"),
        create: () => viteServer,
      });
    }
    const nextServer = this.createNextServer(vfs, scope);
    if (nextServer) {
      registrations.push({
        name: "next",
        port: 3001,
        path: "__next",
        cors: true,
        create: () => nextServer,
      });
    }
    return registrations;
  }

  protected createContainer(deps: BrowserContainerDeps): BrowserContainer {
    return new BrowserContainer(deps);
  }

  async build(): Promise<BrowserContainer> {
    // Request persistent storage to prevent browser eviction of OPFS cache
    // ponytail: not guaranteed in iframes/incognito — best effort
    if (typeof navigator !== "undefined" && navigator.storage?.persist) {
      navigator.storage.persist().catch(() => {
        // Best effort — failure means cache may be evicted under storage pressure
      });
    }

    const resume = this.options.resume;
    if (resume) {
      validateCheckpoint(resume);
      if (this.options.workdirName && this.options.workdirName !== resume.workdir) {
        throw new Error(
          `workdirName "${this.options.workdirName}" does not match checkpoint workdir "${resume.workdir}"`,
        );
      }
    }
    const workdir = this.options.workdirName ?? resume?.workdir ?? "/home/web";
    let vfs: VfsBus | null = null;

    try {
      vfs = this.createVfs();
      if (resume) {
        vfs.restore(resume.vfs);
      }
      // IframeSandbox.init() snapshots the workdir via readdirSync before any
      // file is ever written to it — the dir must exist in the VFS up front.
      await vfs.mkdir(workdir, { recursive: true });
      // Agents commonly write one-off scripts to /tmp; create it up front so
      // `ls /` lists it and writes don't require a prior `mkdir -p`.
      await vfs.mkdir("/tmp", { recursive: true });

      const sandbox = await this.createSandbox();

      let agentSandbox: SandboxBackend | null;
      if (this.options.sandbox) {
        agentSandbox = this.options.sandbox;
      } else if (this.options.dangerouslyAllowSameOrigin) {
        agentSandbox = null;
      } else {
        const iframeSandbox = this.createIframeSandbox(vfs);
        await iframeSandbox.init();
        agentSandbox = iframeSandbox;
      }

      if (resume?.sandbox) {
        if (!agentSandbox || !supportsSnapshots(agentSandbox)) {
          throw new Error(
            "Checkpoint contains sandbox state but the configured backend cannot restore it",
          );
        }
        await agentSandbox.restore(resume.sandbox);
      }

      globalThis.__vfsBus = vfs;
      globalThis.__sandbox = sandbox;

      const runtimeWorker = this.createRuntimeWorker(vfs, sandbox);
      const replService = this.createReplService(vfs, runtimeWorker);
      const packageManager = this.createPackageManager(vfs);
      const events = createEventEmitter();
      const syncServer = createSyncServer({ sandbox });
      // Default: curated WASM tool registry (esbuild/swc) bound to this
      // container's VFS. BootOptions.wasmRegistry overrides for custom tool
      // sets; process workers re-register the same curated set in their own
      // realm (see node-process-worker.ts). Imported from the curated-tools
      // subpath — the package index also exports bundle.ts, whose
      // rolldown/oxc-transform deps must stay out of browser bundles.
      const wasmRegistry = this.options.wasmRegistry ?? createCuratedWasmRegistry({ vfs });
      const shellService = this.createShellService({
        vfs,
        swSandbox: sandbox,
        events,
        packageManager,
        runtimeWorker,
        sandbox: agentSandbox ?? undefined,
        workdir,
        syncServer,
        wasmRegistry,
      });

      const fs = createFileSystem(vfs);
      const { mountTree } = createMount(vfs);
      const { exportTree } = createExport(vfs);

      const httpShimOptions = {
        onPortEvent: (event: string, data: { port: number; url?: string }) => {
          if (data.url) {
            // See ShellService: worker realms cannot read the remote
            // sandbox's scope, so emitted virtual URLs arrive root-relative
            // and are rewritten under the real SW scope here.
            const scope = sandbox.scope;
            if (data.url.startsWith("/") && !data.url.startsWith(scope)) {
              data.url = scope + data.url.slice(1);
            }
            if (event === "server-ready") {
              events.emit("server-ready", data.port, data.url);
            }
            const type = event === "port-close" ? "close" : "open";
            events.emit("port", data.port, type, data.url);
          }
        },
      };

      const deps: BrowserContainerDeps = {
        vfs,
        fs,
        events,
        mountApi: { mountTree },
        exportApi: { exportTree },
        processDeps: {
          shell: shellService,
          runtimeWorker,
          vfs,
          httpShimOptions,
        },
        workdir,
        replService,
        sandbox: agentSandbox ?? undefined,
      };

      const container = this.createContainer(deps);

      installNavigatorUserAgent();

      const runningPreviewServers: PreviewDevServer[] = [];
      const previewRegistrations = this.createPreviewServerRegistrations(vfs, sandbox.scope);
      for (const registration of previewRegistrations) {
        const cleanPath = registration.path.replace(/^\/+|\/+$/g, "");
        const base = `${sandbox.scope}${cleanPath}`;
        const server = registration.create({ vfs, root: workdir, base });
        if (!server) continue;

        await server.start();
        runningPreviewServers.push(server);
        vfs.watch("**", (path) => {
          if (
            path.includes("node_modules") ||
            path.includes("/.bolo/") ||
            path.includes("/.npm-cache/") ||
            registration.ignoreHmr?.(path)
          ) {
            return;
          }
          const canHotUpdate = server.hmrMode === "module" && /\.(?:css|jsx?|tsx?)$/.test(path);
          server.broadcastHmr?.({ type: canHotUpdate ? "update" : "full-reload", path });
        });

        const mountPrefix = `${base}/`;
        sandbox.onFetch(async (req) => {
          const url = new URL(req.url);
          if (!url.pathname.startsWith(mountPrefix) && url.pathname !== base) {
            throw new Error("not handled");
          }
          let serverUrl = req.url;
          if (registration.stripPrefix) {
            const stripped = new URL(req.url);
            stripped.pathname = url.pathname.slice(mountPrefix.length - 1) || "/";
            serverUrl = stripped.toString();
          }
          const response = await server.onFetch(serverUrl, req);
          if (!response) {
            throw new Error("not handled");
          }
          const headers = new Headers(response.headers);
          headers.set("Cross-Origin-Embedder-Policy", "credentialless");
          headers.set("Cross-Origin-Opener-Policy", "same-origin");
          headers.set("Cross-Origin-Resource-Policy", "cross-origin");
          if (registration.cors) {
            // The container host page dynamic-imports compiled framework
            // modules from the virtual origin for data/API execution.
            headers.set("Access-Control-Allow-Origin", "*");
          }
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        });

        // Defer readiness past a macrotask: boot() callers attach listeners
        // only after build() resolves, so a synchronous emit would be lost.
        const readyUrl = `${base}/`;
        setTimeout(() => events.emit("server-ready", registration.port, readyUrl), 0);
      }

      const originalTeardown = container.teardown.bind(container);
      container.teardown = async () => {
        await originalTeardown();
        await Promise.all(runningPreviewServers.map((server) => server.stop()));
        agentSandbox?.dispose();
      };

      return container;
    } catch (err) {
      vfs?.destroy?.();
      throw err;
    }
  }
}
