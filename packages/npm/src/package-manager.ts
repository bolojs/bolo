import type { VfsBus } from "@bolojs/fs";
import { toPmFs } from "./fs-interface.js";
import type { PmFs } from "./fs-interface.js";
import { getLogger } from "@bolojs/log/browser";
import { parse, resolveGraph } from "@bolojs/lockfile";
import type { LockfileGraph, ResolvedGraph, ResolvedGraphPackage } from "@bolojs/lockfile";
import { buildEsmShUrl } from "./esm-sh.js";
import { readPackageJsonWithMeta, writePackageJsonWithMeta } from "./json-edit.js";
import type { PackageJson } from "./json-edit.js";
import { walkDependencies } from "./graph-walker.js";
import { serializeNpmLockfile } from "./lockfile-writer.js";
import type { NpmLockfileV3 } from "./lockfile-writer.js";
import { syntheticPackuments } from "./lockfile-replay.js";
import type { NpmPackument, ResolveCache } from "./registry-resolver.js";
import { materializeVirtualStore } from "./virtual-store.js";
import { collectLifecycleScripts, runLifecycleScripts } from "./lifecycle.js";
import type {
  LifecycleScriptRunner,
  QueuedLifecyclePackage,
  RunScriptsOption,
} from "./lifecycle.js";

const logger = getLogger(["bolo", "npm", "package-manager"]);

export interface ImportMap {
  imports: Record<string, string>;
}

export type InstallStrategyFn = (ctx: InstallContext) => Promise<void>;

export type InstallStrategy = "lockfile-only" | "browser-native" | InstallStrategyFn;

export interface InstallContext {
  lockfileGraph: LockfileGraph;
  vfs: PmFs;
  cwd: string;
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

export interface PackageManagerOptions {
  vfs: PmFs | VfsBus;
  cwd?: string;
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  installStrategy?: InstallStrategy;
  registryBase?: string;
  /**
   * Override fetch for registry packuments and tarballs — the injection
   * point for private-registry auth (wrap fetch to add Authorization
   * headers) or corporate proxies. Defaults to the global fetch.
   */
  fetchFn?: typeof fetch;
  /**
   * Opt-in gate for `preinstall`/`install`/`postinstall`/`prepare` scripts —
   * they are untrusted code and never run by default. `true` runs them for
   * every installed package; a `string[]` allowlist limits execution to the
   * named packages. Requires `scriptRunner`; without one the scripts are
   * skipped with a warning either way.
   */
  runScripts?: RunScriptsOption;
  /**
   * Executor for lifecycle commands — typically a spawned `NodeProcess`
   * worker injected by the container layer (`@bolojs/runtime`). Runs the raw
   * script string with the package dir as cwd.
   */
  scriptRunner?: LifecycleScriptRunner;
  /** Per-script time budget passed to the runner. Default 60_000ms. */
  scriptTimeoutMs?: number;
}

/** Per-call overrides for `install()`. */
export interface InstallOptions {
  /** Overrides the constructor's `runScripts` gate for this install. */
  runScripts?: RunScriptsOption;
}

const DEFAULT_CWD = "/home/web/app";

const DEFAULT_SCRIPT_TIMEOUT_MS = 60_000;

/**
 * Bound on a single tarball fetch. A registry (or proxy) that accepts the
 * connection but never answers would otherwise stall `install()` forever —
 * there is no other ceiling between the resolver and extraction.
 */
const FETCH_TIMEOUT_MS = 30_000;

// ponytail: 7-day TTL is generous; packuments rarely change and the registry
// is the source of truth for dist-tags. Reduce if stale-version bugs appear.
const PACKUMENT_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;

// Build-only tooling that must be installed but has no browser-runtime import.
const BUILD_TOOLING_PACKAGES = new Set(["vite", "typescript", "esbuild"]);

const LOCKFILE_CANDIDATES = [
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];

/**
 * Browser-side package manager. Supports two install strategies:
 * - `browser-native` (default): resolves from the npm registry, walks the
 *   dependency graph, fetches tarballs, and extracts them into `node_modules/`.
 *   Uses a lockfile if present for deterministic installs.
 * - `lockfile-only`: parses a lockfile with `@bolojs/lockfile`, fetches tarballs
 *   via `fetch`, and extracts them into `node_modules/`.
 * A custom function can also be provided as the strategy.
 */
export class PackageManager {
  private vfs: PmFs;
  private cwd: string;
  private stdout?: (chunk: string) => void;
  private stderr?: (chunk: string) => void;
  private installStrategy: InstallStrategy;
  private lastImportMapSpecifiers: string[] | null = null;
  // ponytail: sidecar exec-bit map; lift into VfsBus metadata when more than two consumers need it
  private readonly execBits = new Map<string, number>();
  private registryBase?: string;
  private readonly fetchFn: typeof fetch;
  private readonly fetchOverride?: typeof fetch;
  private runScripts?: RunScriptsOption;
  private scriptRunner?: LifecycleScriptRunner;
  private scriptTimeoutMs?: number;
  /** Packages extracted during the in-flight install that declared lifecycle scripts. */
  private lifecycleQueue: QueuedLifecyclePackage[] = [];

  constructor(options: PackageManagerOptions) {
    this.vfs = toPmFs(options.vfs);
    this.cwd = options.cwd ?? DEFAULT_CWD;
    this.stdout = options.stdout;
    this.stderr = options.stderr;
    this.installStrategy = options.installStrategy ?? "browser-native";
    this.registryBase = options.registryBase;
    // The global fallback resolves at call time, not construction: tests and
    // hosts that stub globalThis.fetch after building the manager must see it.
    this.fetchFn = ((...args) => (this.fetchOverride ?? globalThis.fetch)(...args)) as typeof fetch;
    this.fetchOverride = options.fetchFn;
    this.runScripts = options.runScripts;
    this.scriptRunner = options.scriptRunner;
    this.scriptTimeoutMs = options.scriptTimeoutMs;
  }

  /**
   * Install packages. If no packages are specified, reads from package.json.
   * The `browser-native` strategy uses a lockfile if present, otherwise
   * resolves from the registry. After materialization, queued lifecycle
   * scripts run in dependency-first order when `runScripts` opts in and a
   * `scriptRunner` is configured; otherwise they are skipped with a warning.
   */
  async install(packages?: string[], options?: InstallOptions): Promise<void> {
    this.execBits.clear();
    this.lifecycleQueue = [];
    const strategy = this.installStrategy;

    if (typeof strategy === "function") {
      await strategy(this.buildInstallContext());
    } else if (strategy === "lockfile-only") {
      await this.installLockfileOnly();
    } else {
      await this.installBrowserNative(packages);
    }

    await this.writeImportMap();
    await this.runLifecycle(options);
  }

  /**
   * Return the executable-bit mask (mode & 0o111) recorded for a file during
   * tarball extraction. Returns 0 when no exec bit was recorded.
   */
  getExecBit(path: string): number {
    return this.execBits.get(path) ?? 0;
  }

  /**
   * Generate import map with esm.sh CDN fallback URLs.
   * Emits both an exact entry and a trailing-slash prefix entry per package so
   * subpath imports (e.g. `react-dom/client`, `react/jsx-runtime`) resolve too.
   */
  generateImportMap(packages: string[]): ImportMap {
    const imports: Record<string, string> = {};

    for (const pkg of packages) {
      const [name, version] = this.parsePackageSpecifier(pkg);
      // Do not use esm.sh's `*` externalization here: it re-exposes bare
      // imports inside the CDN module graph, which makes every nested import
      // depend on browser importmap support. esm.sh's default graph uses
      // absolute pinned module URLs, so `react-dom` and the top-level `react`
      // entry resolve to the same underlying module while remaining usable in
      // engines where importmaps are unavailable or unreliable.
      imports[name] = buildEsmShUrl(name, version);
      imports[`${name}/`] = buildEsmShUrl(name, version, false, true);
    }

    return { imports };
  }

  private async installLockfileOnly(): Promise<void> {
    const lockfile = this.detectLockfile();
    if (!lockfile) {
      this.warn("No lockfile found; falling back to browser-native");
      await this.installBrowserNative();
      return;
    }

    try {
      const lockfileGraph = parse(lockfile.content);
      const graph = resolveGraph(lockfileGraph, this.cwd);
      await materializeVirtualStore({
        vfs: this.vfs,
        cwd: this.cwd,
        graph,
        fetchAndExtract: (pkg, targetDir) => this.fetchAndExtract(pkg, targetDir),
        onWarn: (msg) => this.warn(msg),
        execBits: this.execBits,
      });
    } catch (error) {
      this.warn(
        `lockfile-only install failed: ${error instanceof Error ? error.message : String(error)}; falling back to browser-native`,
      );
      await this.installBrowserNative();
    }
  }

  /**
   * Browser-native install: use lockfile if present (deterministic), otherwise
   * resolve from the npm registry. Always writes a package-lock.json after
   * install so subsequent installs are deterministic.
   */
  private async installBrowserNative(packages?: string[]): Promise<void> {
    let graph: ResolvedGraph;
    const detectedLockfile = this.detectLockfile();
    let previousLockfile: NpmLockfileV3 | undefined;
    if (detectedLockfile?.filename === "package-lock.json") {
      try {
        previousLockfile = JSON.parse(String(detectedLockfile.content));
      } catch {
        // ponytail: ignore malformed previous lockfile and write a fresh one
      }
    }

    if (previousLockfile) {
      try {
        graph = await this.installLockAware(packages, previousLockfile);
      } catch (error) {
        this.warn(
          `lock-aware install failed: ${error instanceof Error ? error.message : String(error)}; resolving from registry`,
        );
        graph = await this.resolveFromRegistry(packages);
      }
    } else {
      graph = await this.resolveFromRegistry(packages);
    }

    await materializeVirtualStore({
      vfs: this.vfs,
      cwd: this.cwd,
      graph,
      fetchAndExtract: (pkg, targetDir) => this.fetchAndExtract(pkg, targetDir),
      onWarn: (msg) => this.warn(msg),
      execBits: this.execBits,
    });

    const pkgJson = this.readPackageJson();
    const rootDeps =
      packages && packages.length > 0
        ? this.specifiersToDeps(packages)
        : { ...pkgJson?.dependencies, ...pkgJson?.devDependencies };
    const lockfileContent = serializeNpmLockfile(
      graph,
      rootDeps,
      pkgJson?.name,
      pkgJson?.version,
      previousLockfile,
    );
    await this.vfs.writeFile(`${this.cwd}/package-lock.json`, lockfileContent);
  }

  /**
   * Lock-aware install: replay locked resolutions from a `package-lock.json`
   * via synthetic packuments. Locked names skip the network; names not in the
   * lockfile (or whose locked version no longer satisfies the requested
   * range) fall back to the registry for just that name.
   */
  private async installLockAware(
    packages: string[] | undefined,
    lockfile: NpmLockfileV3,
  ): Promise<ResolvedGraph> {
    const synthetic = syntheticPackuments(lockfile);
    const released = new Set<string>();
    const source = async (name: string): Promise<NpmPackument | undefined> => {
      if (released.has(name)) return undefined;
      return synthetic.get(name);
    };

    const maxAttempts = 32;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.resolveFromRegistry(packages, source);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const staleMatch = message.match(/^No version of (\S+) satisfies /);
        if (!staleMatch) throw error;
        const staleName = staleMatch[1]!;
        if (released.has(staleName)) {
          throw new Error(`Stale lock entry for ${staleName} could not be resolved from registry`);
        }
        this.warn(
          `Lock entry for ${staleName} does not satisfy requested range; resolving from registry`,
        );
        released.add(staleName);
      }
    }

    throw new Error("Lock-aware install exceeded maximum retry attempts");
  }

  private async resolveFromRegistry(
    packages?: string[],
    packumentSource?: (name: string) => Promise<NpmPackument | undefined>,
  ): Promise<ResolvedGraph> {
    const pkgJson = this.readPackageJson();
    const rootDeps =
      packages && packages.length > 0
        ? this.specifiersToDeps(packages)
        : { ...pkgJson?.dependencies, ...pkgJson?.devDependencies };

    const cache: ResolveCache = {
      get: async (name) => {
        const cachePath = `${this.cwd}/.npm-cache/${name}.json`;
        try {
          const content = this.vfs.readFileSync(cachePath, "utf8") as string;
          const cached = JSON.parse(content);
          if (Date.now() - cached.timestamp < PACKUMENT_CACHE_TTL) {
            return cached.packument as NpmPackument;
          }
        } catch {
          // cache miss
        }
        return null;
      },
      set: async (name, packument) => {
        const cachePath = `${this.cwd}/.npm-cache/${name}.json`;
        const dir = cachePath.substring(0, cachePath.lastIndexOf("/"));
        if (!this.vfs.existsSync(dir)) {
          this.vfs.mkdirSync(dir, { recursive: true });
        }
        this.vfs.writeFileSync(cachePath, JSON.stringify({ timestamp: Date.now(), packument }));
      },
    };

    return walkDependencies(
      rootDeps,
      this.fetchFn,
      (msg) => this.warn(msg),
      cache,
      this.registryBase,
      packumentSource,
    );
  }

  private readPackageJson(): {
    name: string;
    version: string;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  } | null {
    try {
      const content = this.vfs.readFileSync(`${this.cwd}/package.json`, "utf8") as string;
      const { data: pkg } = readPackageJsonWithMeta(content);
      return {
        name: pkg.name ?? "app",
        version: pkg.version ?? "1.0.0",
        dependencies: pkg.dependencies ?? {},
        devDependencies: pkg.devDependencies ?? {},
      };
    } catch {
      return null;
    }
  }

  private async writePackageJson(data: PackageJson): Promise<void> {
    const path = `${this.cwd}/package.json`;
    let content: string;
    try {
      const existing = this.vfs.readFileSync(path, "utf8") as string;
      const { indent, trailingNewline } = readPackageJsonWithMeta(existing);
      content = writePackageJsonWithMeta(data, indent, trailingNewline);
    } catch {
      // ponytail: default to 2-space + trailing newline when package.json is missing
      content = writePackageJsonWithMeta(data, "  ", true);
    }
    await this.vfs.writeFile(path, content);
  }

  private specifiersToDeps(specifiers: string[]): Record<string, string> {
    const deps: Record<string, string> = {};
    for (const spec of specifiers) {
      const [name, version] = this.parsePackageSpecifier(spec);
      deps[name] = version ?? "*";
    }
    return deps;
  }

  private buildInstallContext(): InstallContext {
    const lockfile = this.detectLockfile();
    const lockfileGraph: LockfileGraph = lockfile
      ? parse(lockfile.content)
      : { packages: new Map(), catalogs: {}, importers: [], meta: { format: "npm", version: "3" } };
    return {
      lockfileGraph,
      vfs: this.vfs,
      cwd: this.cwd,
      stdout: this.stdout ?? (() => {}),
      stderr: this.stderr ?? (() => {}),
    };
  }

  private detectLockfile(): { content: string | Uint8Array; filename: string } | null {
    for (const name of LOCKFILE_CANDIDATES) {
      const path = `${this.cwd}/${name}`;
      if (!this.vfs.existsSync(path)) continue;
      const isBinary = name.endsWith(".lockb");
      const content = isBinary
        ? new Uint8Array(this.vfs.readFileSync(path) as Uint8Array)
        : (this.vfs.readFileSync(path, "utf8") as string);
      return { content, filename: name };
    }
    return null;
  }

  private async fetchAndExtract(pkg: ResolvedGraphPackage, targetDir: string): Promise<void> {
    if (!pkg.resolvedUrl) {
      throw new Error(`No resolved URL for ${pkg.name}@${pkg.version}`);
    }
    const res = await this.fetchFn(pkg.resolvedUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${pkg.resolvedUrl}: ${res.status}`);
    }
    const buffer = new Uint8Array(await res.arrayBuffer());

    if (pkg.integrity) {
      const warnings: string[] = [];
      await verifyIntegrity(buffer, pkg.integrity, pkg.resolvedUrl, warnings);
      for (const warning of warnings) {
        this.warn(warning);
      }
    }

    if (this.vfs.existsSync(targetDir)) {
      this.vfs.rmSync(targetDir, { recursive: true });
    }
    this.vfs.mkdirSync(targetDir, { recursive: true });

    await extractTarballStreaming(buffer, targetDir, this.vfs, this.execBits);

    try {
      const pkgJsonContent = this.vfs.readFileSync(`${targetDir}/package.json`, "utf8") as string;
      const { data: pkgJson } = readPackageJsonWithMeta(pkgJsonContent);
      const { scripts, hasBindingGyp } = collectLifecycleScripts(
        pkgJson.scripts,
        this.vfs.existsSync(`${targetDir}/binding.gyp`),
      );
      if (Object.keys(scripts).length > 0) {
        this.lifecycleQueue.push({
          depPath: pkg.depPath,
          name: pkg.name,
          version: pkg.version,
          dir: targetDir,
          optional: pkg.optional,
          scripts,
          hasBindingGyp,
          resolvedDependencies: pkg.resolvedDependencies,
        });
      }
    } catch {
      // ponytail: ignore missing/unreadable package.json after extraction
    }
  }

  /**
   * Post-materialization lifecycle pass. `runScripts` is opt-in (lifecycle
   * scripts are untrusted code) and requires a `scriptRunner`; without either,
   * the queued scripts degrade to per-script warnings — the historical
   * behavior for this package.
   */
  private async runLifecycle(options?: InstallOptions): Promise<void> {
    await runLifecycleScripts({
      queue: this.lifecycleQueue,
      allow: options?.runScripts ?? this.runScripts ?? false,
      runner: this.scriptRunner,
      timeoutMs: this.scriptTimeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS,
      projectCwd: this.cwd,
      stdout: this.stdout ?? (() => {}),
      stderr: this.stderr ?? (() => {}),
      onWarn: (msg) => this.warn(msg),
    });
  }

  private warn(message: string): void {
    if (this.stderr) this.stderr(`[package-manager] ${message}\n`);
    else logger.warn(message);
  }

  private parsePackageSpecifier(spec: string): [string, string | undefined] {
    if (spec.startsWith("jsr:")) {
      const withoutPrefix = spec.slice(4);
      const parts = withoutPrefix.split("@");
      if (withoutPrefix.startsWith("@")) {
        const name = parts.slice(0, 2).join("@");
        const version = parts.slice(2).join("@");
        return [name, version || undefined];
      }
      const [name, version] = parts;
      return [name, version || undefined];
    }

    const parts = spec.split("@");
    if (parts.length === 1) {
      return [spec, undefined];
    }

    if (spec.startsWith("@")) {
      if (parts.length === 2) {
        return [spec, undefined];
      }
      const name = parts.slice(0, 2).join("@");
      const version = parts.slice(2).join("@");
      return [name, version];
    }

    const name = parts[0];
    const version = parts.slice(1).join("@");
    return [name, version];
  }

  private async writeImportMap(): Promise<void> {
    const importMapPath = `${this.cwd}/importmap.json`;
    const packages = this.getImportMapPackageSpecifiers();
    if (packages.length === 0 && this.lastImportMapSpecifiers) {
      // ponytail: package.json can be transiently missing during install; keep
      // the previous importmap rather than writing an empty one.
      return;
    }
    const importMap = this.generateImportMap(packages);
    this.lastImportMapSpecifiers = packages;

    await this.vfs.writeFile(importMapPath, JSON.stringify(importMap, null, 2));
  }

  /**
   * Top-level deps declared in package.json (dependencies + devDependencies),
   * excluding build-only tooling, resolved to their actually-installed version
   * where available (falls back to the declared range, else unversioned).
   * If package.json is missing or empty, returns the last-known-good specifiers.
   */
  private getImportMapPackageSpecifiers(): string[] {
    try {
      const packageJsonPath = `${this.cwd}/package.json`;
      const content = this.vfs.readFileSync(packageJsonPath, "utf8") as string;
      const { data: pkg } = readPackageJsonWithMeta(content);
      const declared: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };

      if (Object.keys(declared).length === 0) {
        return this.lastImportMapSpecifiers ?? [];
      }

      return Object.keys(declared)
        .filter((name) => !BUILD_TOOLING_PACKAGES.has(name))
        .map((name) => {
          const version = this.readInstalledVersion(name) ?? declared[name];
          return version ? `${name}@${version}` : name;
        });
    } catch {
      return this.lastImportMapSpecifiers ?? [];
    }
  }

  private readInstalledVersion(name: string): string | undefined {
    try {
      const packageJsonPath = `${this.cwd}/node_modules/${name}/package.json`;
      const content = this.vfs.readFileSync(packageJsonPath, "utf8") as string;
      return JSON.parse(content).version;
    } catch {
      return undefined;
    }
  }
}

const textDecoder = new TextDecoder();

const decodeTarField = (header: Uint8Array, start: number, length: number): string =>
  textDecoder
    .decode(header.slice(start, start + length))
    .split(String.fromCharCode(0))[0]
    .trim();

/**
 * Decompress gzip data using the native `DecompressionStream` Web API.
 * Replaces the `pako` dependency — one fewer thing to bundle.
 */
const decompressGzip = async (compressed: Uint8Array): Promise<Uint8Array> => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(compressed);
      controller.close();
    },
  });
  const decompressed = stream.pipeThrough(new DecompressionStream("gzip"));
  const reader = decompressed.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLength += value.length;
  }
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
};

/**
 * Streaming tar extraction: decompresses and parses entries incrementally,
 * writing each file to the vfs as its bytes arrive. Peak memory is the
 * largest single entry plus in-flight chunks — not the whole compressed +
 * decompressed tarball — which is what previously killed installs of large
 * trees (astro/nuxt: "Array buffer allocation failed").
 */
const extractTarballStreaming = async (
  compressed: Uint8Array,
  targetDir: string,
  vfs: PmFs,
  execBits?: Map<string, number>,
): Promise<void> => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(compressed);
      controller.close();
    },
  });
  const reader = stream.pipeThrough(new DecompressionStream("gzip")).getReader();

  let pending: Uint8Array[] = [];
  let pendingLength = 0;
  let streamDone = false;

  const fill = async (): Promise<void> => {
    if (streamDone) return;
    const { done, value } = await reader.read();
    if (done) {
      streamDone = true;
      return;
    }
    pending.push(value);
    pendingLength += value.length;
  };

  const take = async (n: number): Promise<Uint8Array> => {
    while (pendingLength < n && !streamDone) await fill();
    const out = new Uint8Array(Math.min(n, pendingLength));
    let written = 0;
    while (written < out.length) {
      const head = pending[0];
      const need = out.length - written;
      if (head.length <= need) {
        out.set(head, written);
        written += head.length;
        pendingLength -= head.length;
        pending.shift();
      } else {
        out.set(head.slice(0, need), written);
        pending[0] = head.slice(need);
        pendingLength -= need;
        written += need;
      }
    }
    return out;
  };

  const hardLinkContent = new Map<string, Uint8Array>();
  for (;;) {
    const header = await take(512);
    if (header.length < 512 || header.every((b) => b === 0)) break;

    const name = decodeTarField(header, 0, 100);
    const mode = parseInt(decodeTarField(header, 100, 8).trim(), 8) || 0;
    const size = parseInt(decodeTarField(header, 124, 12).trim(), 8) || 0;
    const type = decodeTarField(header, 156, 1);
    const linkname = decodeTarField(header, 157, 100);
    const prefix = decodeTarField(header, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const relative = sanitizeEntryPath(fullName);
    const padded = Math.ceil(size / 512) * 512;

    const content = size > 0 ? await take(padded) : new Uint8Array(0);
    const fileBytes = content.slice(0, size);

    if (relative === null) continue;
    if (type !== "0" && type !== "1" && type !== "2" && type !== "5") continue;

    const targetPath = `${targetDir}/${relative}`;
    if (type === "5" || fullName.endsWith("/")) {
      if (!vfs.existsSync(targetPath)) {
        vfs.mkdirSync(targetPath, { recursive: true });
      }
    } else if (type === "2") {
      const linkParent = relative.substring(0, relative.lastIndexOf("/"));
      const linkTarget = linkParent ? `${linkParent}/${linkname}` : linkname;
      if (typeof vfs.symlinkSync === "function") {
        ensureParentDir(vfs, targetPath);
        vfs.symlinkSync(linkTarget, targetPath, "file");
      }
    } else if (type === "1") {
      const sourceContent = hardLinkContent.get(linkname);
      if (sourceContent) {
        ensureParentDir(vfs, targetPath);
        vfs.writeFileSync(targetPath, sourceContent);
        hardLinkContent.set(fullName, sourceContent);
        if (execBits && (mode & 0o111) !== 0) execBits.set(targetPath, mode & 0o111);
      }
    } else {
      ensureParentDir(vfs, targetPath);
      vfs.writeFileSync(targetPath, fileBytes);
      hardLinkContent.set(fullName, fileBytes);
      if (execBits && (mode & 0o111) !== 0) execBits.set(targetPath, mode & 0o111);
    }
  }
};

const SRI_ALGORITHMS: ReadonlyArray<{ prefix: string; subtle: string }> = [
  { prefix: "sha512", subtle: "SHA-512" },
  { prefix: "sha384", subtle: "SHA-384" },
  { prefix: "sha256", subtle: "SHA-256" },
  { prefix: "sha1", subtle: "SHA-1" },
];

const bytesToBase64 = (bytes: Uint8Array): string => {
  // ponytail: chunk to avoid String.fromCharCode stack overflow on large buffers
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  }
  return btoa(binary);
};

/**
 * Verify tarball integrity against an npm-style SRI string. Tries algorithms
 * from strongest to weakest. Unsupported algorithms warn and degrade gracefully.
 */
export const verifyIntegrity = async (
  buffer: Uint8Array,
  integrity: string,
  key: string,
  warnings: string[],
): Promise<boolean> => {
  const entries = integrity.trim().split(/\s+/);
  for (const { prefix, subtle } of SRI_ALGORITHMS) {
    const entry = entries.find((c) => c.startsWith(`${prefix}-`));
    if (!entry) continue;
    const expected = entry.slice(prefix.length + 1).split("?")[0];
    // ponytail: buffer is always ArrayBuffer-backed (from fetch.arrayBuffer),
    // but TS's Uint8Array<ArrayBufferLike> type widens to include SharedArrayBuffer.
    const hashBuffer = await crypto.subtle.digest(subtle, buffer as unknown as ArrayBuffer);
    const actual = bytesToBase64(new Uint8Array(hashBuffer));
    if (actual !== expected) {
      throw new Error(`integrity mismatch for ${key}: expected ${expected}, got ${actual}`);
    }
    return true;
  }
  warnings.push(
    `integrity: ${key} uses unsupported algorithm (${integrity}) — verification skipped`,
  );
  return true;
};

const ensureParentDir = (vfs: PmFs, path: string): void => {
  const dir = path.substring(0, path.lastIndexOf("/"));
  if (dir && !vfs.existsSync(dir)) {
    vfs.mkdirSync(dir, { recursive: true });
  }
};

/**
 * Minimal USTAR tar extractor. npm tarballs contain a leading `package/`
 * directory that is stripped so files land directly under the target package
 * directory (e.g. `node_modules/foo/package.json`).
 */
function sanitizeEntryPath(rawPath: string): string | null {
  const trimmed = rawPath.replace(/\/+$/, "");
  if (trimmed.startsWith("/")) return null;
  const segments = trimmed.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.includes("..")) return null; // path traversal — never valid in a package
  segments.shift(); // strip the wrapper dir (package/ or whatever name)
  if (segments.length === 0) return null;
  return segments.join("/");
}

export const extractTarball = (
  buffer: Uint8Array,
  targetDir: string,
  vfsInput: PmFs | VfsBus,
  execBits?: Map<string, number>,
): void => {
  const vfs = toPmFs(vfsInput);
  const hardLinkContent = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset < buffer.length) {
    const header = buffer.slice(offset, offset + 512);

    // Two zero blocks mark the end of the archive.
    if (header.every((b) => b === 0)) {
      offset += 512;
      if (offset < buffer.length && buffer.slice(offset, offset + 512).every((b) => b === 0)) break;
      continue;
    }

    const name = decodeTarField(header, 0, 100);
    const mode = parseInt(decodeTarField(header, 100, 8).trim(), 8) || 0;
    const size = parseInt(decodeTarField(header, 124, 12).trim(), 8) || 0;
    const type = decodeTarField(header, 156, 1);
    const linkname = decodeTarField(header, 157, 100);
    const prefix = decodeTarField(header, 345, 155);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const relative = sanitizeEntryPath(fullName);
    const dataOffset = 512 + Math.ceil(size / 512) * 512;

    if (relative === null) {
      offset += dataOffset; // ponytail: silent skip matches burrow; could log at debug if helpful
      continue;
    }
    if (type !== "0" && type !== "1" && type !== "2" && type !== "5") {
      offset += dataOffset;
      continue;
    }

    const targetPath = `${targetDir}/${relative}`;
    const content = buffer.slice(offset + 512, offset + 512 + size);

    if (type === "5" || fullName.endsWith("/")) {
      if (!vfs.existsSync(targetPath)) {
        vfs.mkdirSync(targetPath, { recursive: true });
      }
    } else if (type === "2") {
      const linkParent = relative.substring(0, relative.lastIndexOf("/"));
      const linkTarget = linkParent ? `${linkParent}/${linkname}` : linkname;
      if (typeof vfs.symlinkSync === "function") {
        ensureParentDir(vfs, targetPath);
        vfs.symlinkSync(linkTarget, targetPath, "file");
      } else {
        // ponytail: VfsBus lacks a symlink method; in-tarball symlinks are skipped
      }
    } else if (type === "1") {
      const sourceContent = hardLinkContent.get(linkname);
      if (sourceContent) {
        ensureParentDir(vfs, targetPath);
        vfs.writeFileSync(targetPath, sourceContent);
        hardLinkContent.set(fullName, sourceContent);
        if (execBits && (mode & 0o111) !== 0) {
          execBits.set(targetPath, mode & 0o111);
        }
      } else {
        // ponytail: forward hard-link references are skipped
      }
    } else {
      ensureParentDir(vfs, targetPath);
      vfs.writeFileSync(targetPath, content);
      hardLinkContent.set(fullName, content);
      if (execBits && (mode & 0o111) !== 0) {
        execBits.set(targetPath, mode & 0o111);
      }
    }

    offset += dataOffset;
  }
};
