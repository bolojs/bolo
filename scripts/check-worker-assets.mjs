#!/usr/bin/env node
/**
 * Post-build guard for issue #263: every `new Worker(new URL("/abs/path",
 * import.meta.url))` in built output must reference a file the bundler
 * actually emitted. The bundling-worker regression shipped because
 * bundle-offthread derived its worker URL by string-replacing import.meta.url,
 * so the build never emitted bundle-worker.js and production workers 404'd
 * into HTML ("bundling worker error").
 *
 * Usage: node scripts/check-worker-assets.mjs <distDir> [distDir...]
 * Exits 1 if any referenced worker asset is missing.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const distDirs = process.argv.slice(2);
if (distDirs.length === 0) {
  console.error("usage: check-worker-assets.mjs <distDir> [distDir...]");
  process.exit(2);
}

const walkJs = (dir, out = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkJs(path, out);
    else if (entry.name.endsWith(".js")) out.push(path);
  }
  return out;
};

// Matches the emitted form `new Worker(new URL(`/abs/path`, ``+import.meta.url)`.
// Relative specifiers (`./job.ts` inside bundled example source strings) are
// skipped: only site-absolute URLs are bundler-emitted assets.
const WORKER_URL = /new\s+Worker\s*\(\s*new\s+URL\s*\(\s*[`'"]([^`'"]+)[`'"]/g;

let failures = 0;
for (const distDir of distDirs) {
  if (!existsSync(distDir)) {
    console.error(`check-worker-assets: missing dist dir ${distDir}`);
    failures++;
    continue;
  }
  for (const file of walkJs(distDir)) {
    const code = readFileSync(file, "utf8");
    for (const match of code.matchAll(WORKER_URL)) {
      const url = match[1];
      if (!url.startsWith("/")) continue;
      const segments = url.split(/[?#]/)[0].split("/").filter(Boolean);
      // The URL is site-absolute; the app may be mounted under a base path
      // (e.g. /compat/), so try the full path and every suffix until one
      // resolves inside this dist root.
      let found = false;
      for (let i = 0; i < segments.length && !found; i++) {
        found = existsSync(join(distDir, ...segments.slice(i)));
      }
      if (!found) {
        failures++;
        console.error(
          `check-worker-assets: ${file} references worker asset ${url} which was not emitted under ${distDir}`,
        );
      }
    }
  }
}

if (failures > 0) {
  console.error(`check-worker-assets: ${failures} missing worker asset(s)`);
  process.exit(1);
}
console.log("check-worker-assets: all referenced worker assets exist");
