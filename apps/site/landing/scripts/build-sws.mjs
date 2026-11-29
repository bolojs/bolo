// Generates the per-subsite service workers in public/<name>/sw.js plus the
// root public/sw.js from the single classic-script artifact that
// packages/sw-sandbox/scripts/build-classic-sw.mjs builds from src/sw.ts.
// The hand-copied SW debt (see examples/app-builder/README) is fixed by
// deriving every worker from initSW() so the protocol can evolve in one
// place.
//
// Run via `pnpm build:sw` (also wired into `pnpm build`). Requires
// `pnpm build` in packages/sw-sandbox to have run first (turbo handles the
// ordering via the workspace dependency).

import { copyFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));
const requireFromApp = createRequire(join(appDir, "package.json"));
const sandboxPkgPath = requireFromApp.resolve("@bolojs/sandbox/package.json");
const classicSwPath = join(dirname(sandboxPkgPath), "dist", "sw-classic.js");

const SUBSITES = ["ide", "sandbox", "app", "vibe"];

let script;
try {
  script = readFileSync(classicSwPath, "utf8");
} catch {
  throw new Error(
    `@bolojs/sandbox is not built: ${classicSwPath} is missing. Run \`pnpm build\` in packages/sw-sandbox.`,
  );
}

copyFileSync(classicSwPath, join(appDir, "public", "sw.js"));
console.log(`wrote ${join(appDir, "public", "sw.js")}`);
for (const name of SUBSITES) {
  const outPath = join(appDir, "public", name, "sw.js");
  copyFileSync(classicSwPath, outPath);
  console.log(`wrote ${outPath}`);
}
