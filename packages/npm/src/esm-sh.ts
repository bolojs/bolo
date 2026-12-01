/**
 * Builds an esm.sh CDN URL for a package. Shared by `PackageManager`'s
 * install-time import map and `wasm-registry`'s bundle-time esm.sh fallback
 * (bare imports that can't be resolved off the installed `node_modules`).
 */
export const buildEsmShUrl = (
  name: string,
  version?: string,
  external = false,
  trailingSlash = false,
): string => {
  // Semver ranges such as ^19 are valid esm.sh specifiers but not valid URL
  // path characters in WebKit. Percent-encode the range while leaving exact
  // versions unchanged.
  const versionPart = version ? `@${encodeURIComponent(version)}` : "";
  const prefix = external ? "*" : "";
  const suffix = trailingSlash ? "/" : "";
  return `https://esm.sh/${prefix}${name}${versionPart}${suffix}`;
};
