#!/usr/bin/env node
/**
 * Control-picker: given the files a PR touches and a matrix-results JSON
 * carrying per-package usage records, select the packages whose exercised
 * runtime surfaces intersect the PR — the regression-control set. See
 * docs/internal/feature-usage-tracking.md.
 *
 * Usage:
 *   node bin/controls.js --files a.ts b.ts ... --matrix results.json
 *   git diff --name-only origin/main | node bin/controls.js --matrix results.json --stdin
 *
 * Output: one package per line on stdout; reasoning lines on stderr.
 */

import { readFile } from "node:fs/promises";

const args = process.argv.slice(2);
const readStdin = args.includes("--stdin");
const matrixPath = args[args.indexOf("--matrix") + 1] || null;
let files = [];
if (readStdin) {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  files = chunks
    .join("")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
} else {
  const fi = args.indexOf("--files");
  if (fi >= 0) files = args.slice(fi + 1).filter((a) => !a.startsWith("--") && a !== matrixPath);
}

/**
 * Surface tags per changed-file pattern. Coarse by design — a file pattern
 * maps to the surfaces its code participates in; the usage data validates
 * the mapping over time (the doc: where table and data disagree, data wins).
 */
const SURFACE_RULES = [
  // shim packages: filename keys the builtin surface
  { pattern: /node-runtime-shims\/src\/fs-shim/, surfaces: ["builtin:fs", "builtin:fs/promises"] },
  { pattern: /node-runtime-shims\/src\/process-shim/, surfaces: ["builtin:process"] },
  { pattern: /node-runtime-shims\/src\/module-shim/, surfaces: ["builtin-resolution"] },
  { pattern: /node-runtime-shims\/src\/worker/, surfaces: ["workers"] },
  { pattern: /node-runtime-shims\/src\/child-process/, surfaces: ["child_process"] },
  { pattern: /node-runtime-shims\//, surfaces: ["builtins"] },
  { pattern: /node-web-shims\/src\/http/, surfaces: ["builtin:http", "builtin:https"] },
  { pattern: /node-web-shims\/src\/net/, surfaces: ["builtin:net"] },
  { pattern: /node-web-shims\/src\/wasi/, surfaces: ["builtin:wasi"] },
  { pattern: /node-web-shims\//, surfaces: ["builtins"] },
  // the bundler: conversion, interop, deferral, builtin-binding all live here
  {
    pattern: /wasm-registry\/src\/bundle\.ts/,
    surfaces: ["conversions", "deferrals", "builtin-resolution", "interop"],
  },
  {
    pattern: /wasm-registry\/src\/bundle-offthread|bundle-worker/,
    surfaces: ["snapshot-transfer", "worker-bundling"],
  },
  { pattern: /wasm-registry\/src\/native-addon/, surfaces: ["wasi-bridge", "native-addons"] },
  { pattern: /wasm-registry\//, surfaces: ["bundling"] },
  // install engine
  { pattern: /npm\/src\//, surfaces: ["install"] },
  // runtime: exec realms, spawn, websockets
  { pattern: /runtime\/src\/shell-service/, surfaces: ["exec", "builtin-resolution"] },
  { pattern: /runtime\/src\/node-process/, surfaces: ["exec", "workers"] },
  { pattern: /runtime\//, surfaces: ["exec"] },
  { pattern: /sw-sandbox\//, surfaces: ["network", "ws-cross-realm"] },
  { pattern: /vfs-bus\//, surfaces: ["vfs"] },
];

const surfacesOf = (file) => {
  const hits = new Set();
  for (const rule of SURFACE_RULES) {
    if (rule.pattern.test(file)) for (const s of rule.surfaces) hits.add(s);
  }
  return hits;
};

const allSurfaces = new Set();
for (const f of files) for (const s of surfacesOf(f)) allSurfaces.add(s);

if (allSurfaces.size === 0) {
  console.error("no runtime surfaces matched — empty control set (docs/tooling-only change?)");
  process.exit(0);
}
console.error("surfaces touched:", [...allSurfaces].join(", "));

const matrix = JSON.parse(await readFile(matrixPath, "utf8"));
const rows = matrix.results || matrix.packages || [];

const intersects = (usage) => {
  if (!usage) return null;
  const reasons = [];
  const builtins = Object.keys(usage.builtins || {});
  if (allSurfaces.has("builtin-resolution") && builtins.length > 0) reasons.push("uses builtins");
  for (const b of builtins) {
    if (allSurfaces.has(`builtin:${b}`)) reasons.push(`uses ${b}`);
    if (allSurfaces.has("builtins")) reasons.push(`uses ${b}`);
  }
  const conv = usage.conversions || {};
  if (allSurfaces.has("conversions") && (conv.cjs > 0 || conv.umd > 0))
    reasons.push(`conversions cjs:${conv.cjs} umd:${conv.umd}`);
  if (
    allSurfaces.has("deferrals") &&
    ((usage.deferrals || []).length > 0 || (usage.builtinDeferrals || []).length > 0)
  ) {
    reasons.push(
      `deferrals ${(usage.deferrals || []).length}+${(usage.builtinDeferrals || []).length}`,
    );
  }
  if (allSurfaces.has("interop") && (conv.cjs > 0 || conv.umd > 0 || conv.bareRequires > 0))
    reasons.push("interop conversions");
  return reasons.length > 0 ? reasons : null;
};

const picked = [];
for (const row of rows) {
  if (!row || typeof row !== "object" || !row.name) continue;
  if (row.status === "skip") continue;
  const reasons = intersects(row.usage);
  if (reasons) {
    picked.push(row.name);
    console.error(`  ${row.name}: ${reasons.slice(0, 2).join("; ")}`);
  }
}

// packages without usage data can never be selected by intersection — say so
// once, because absence is the honest signal to go measure, not a pass.
const unmeasured = rows.filter((r) => r && r.name && !r.usage && r.status !== "skip").length;
if (unmeasured > 0)
  console.error(
    `note: ${unmeasured} packages carry no usage record yet — they cannot be control-picked`,
  );

console.log(picked.join("\n"));
