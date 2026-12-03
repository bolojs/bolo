/*
 * Adapted from almostnode's npm browser-module serving
 * (src/frameworks/npm-serve.ts), Copyright (c) 2026 almostnode contributors.
 * MIT license; see THIRD_PARTY_LICENSES/almostnode-MIT.txt.
 */
import type { VfsBus } from "@bolojs/fs";
import { bundleEntry, bundleEntryOffthread } from "@bolojs/registry";

const ENTRY_CONDITIONS = ["browser", "import", "module", "require", "default"] as const;

const resolveExportEntry = (entry: unknown): string | undefined => {
  if (typeof entry === "string") return entry;
  if (typeof entry === "object" && entry !== null) {
    const object = entry as Record<string, unknown>;
    for (const condition of ENTRY_CONDITIONS) {
      const resolved = resolveExportEntry(object[condition]);
      if (resolved) return resolved;
    }
  }
  return undefined;
};

const isFile = (vfs: VfsBus, path: string): boolean => {
  try {
    return !vfs.hot.statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export interface NpmPackageResolution {
  readonly packageName: string;
  readonly entryPath: string;
  readonly packageJson: Record<string, unknown>;
}

/** Resolve a bare npm specifier to its browser-preferred installed entry in
 * the project's virtual node_modules. Supports package exports, nested
 * conditions, main/module fallback, and direct subpath files. */
export const resolveNpmPackageEntry = async (
  vfs: VfsBus,
  root: string,
  specifier: string,
): Promise<NpmPackageResolution | null> => {
  const parts = specifier.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  const isScoped = parts[0].startsWith("@");
  const packageName = isScoped ? parts.slice(0, 2).join("/") : parts[0];
  if (!packageName || (isScoped && parts.length < 2)) return null;
  const subPath = parts.slice(isScoped ? 2 : 1).join("/");
  const packageDir = `${root}/node_modules/${packageName}`;
  const packageJsonPath = `${packageDir}/package.json`;
  if (!isFile(vfs, packageJsonPath)) return null;

  try {
    const packageJson = JSON.parse(String(vfs.hot.readFileSync(packageJsonPath, "utf8"))) as Record<
      string,
      unknown
    >;
    const exportsField = packageJson.exports;
    if (exportsField && typeof exportsField === "object") {
      const key = subPath ? `./${subPath}` : ".";
      const entry = resolveExportEntry((exportsField as Record<string, unknown>)[key]);
      if (entry) {
        const fullPath = `${packageDir}/${entry.replace(/^\.\//, "")}`;
        if (isFile(vfs, fullPath)) return { packageName, entryPath: fullPath, packageJson };
      }
    }

    if (!subPath) {
      const main = packageJson.module ?? packageJson.main;
      if (typeof main === "string") {
        const fullPath = `${packageDir}/${main.replace(/^\.\//, "")}`;
        if (isFile(vfs, fullPath)) return { packageName, entryPath: fullPath, packageJson };
      }
      const index = `${packageDir}/index.js`;
      if (isFile(vfs, index)) return { packageName, entryPath: index, packageJson };
    } else {
      const direct = `${packageDir}/${subPath}`;
      for (const ext of ["", ".js", ".mjs", ".cjs", ".json"]) {
        if (isFile(vfs, direct + ext)) {
          return { packageName, entryPath: direct + ext, packageJson };
        }
      }
    }
  } catch {
    return null;
  }
  return null;
};

const dependsOnReact = (packageJson: Record<string, unknown>): boolean => {
  for (const field of ["dependencies", "peerDependencies"]) {
    const deps = packageJson[field];
    if (deps && typeof deps === "object" && ("react" in deps || "react-dom" in deps)) return true;
  }
  return false;
};

/** Whether local bundling is currently safe for a package. React-dependent
 * packages stay on the CDN resolution path until the bundler supports
 * externals; bundling them inline would duplicate the React singleton and
 * break hooks/Refresh. */
export const canBundleNpmPackage = (packageJson: Record<string, unknown>): boolean =>
  !dependsOnReact(packageJson);

export const bundleNpmModule = async (
  vfs: VfsBus,
  root: string,
  specifier: string,
): Promise<string> => {
  const resolution = await resolveNpmPackageEntry(vfs, root, specifier);
  if (!resolution) throw new Error(`npm package is not installed: ${specifier}`);
  if (!canBundleNpmPackage(resolution.packageJson)) {
    throw new Error(`npm package ${specifier} requires external React resolution`);
  }
  try {
    new BroadcastChannel("wedgebc").postMessage("[npm] bundling " + specifier);
  } catch {
    /* noop */
  }
  const useOffthread = typeof Worker === "function" && typeof document === "object";
  const result = useOffthread
    ? await bundleEntryOffthread(resolution.entryPath, { vfs, cwd: root, cjsInterop: "convert" })
    : await bundleEntry(resolution.entryPath, { vfs, cwd: root, cjsInterop: "convert" });
  const warningComment = result.warnings.length
    ? `// bolo npm bundle warnings:\n${result.warnings.map((w) => `// - ${w}`).join("\n")}\n`
    : "";
  return `${warningComment}${result.code}`;
};
