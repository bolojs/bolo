---
title: Feature-Usage Tracking and Regression Attribution
description: Per-package annotation of which bolo runtime surfaces each compat-matrix entry exercises, derived automatically, so regressions attribute to runtime surface area.
---

# Feature-Usage Tracking and Regression Attribution

Status: design, 2026-12-05. Trigger: nightly scores move without explanation,
and fixes land without a way to know which packages they should affect.

## The problem

The compat matrix measures pass/fail/partial per package, but nothing records
*why* a package needs bolo at all: which shims, which vfs paths, which bundler
features (CJS conversion, UMD scan, wasi bridging, cross-realm websockets).
Consequences we have already lived:

- A conversion change (#303) merged green on its controls but the vite lane
  regressed unnoticed until a manual re-run.
- The fs/promises deferral bug (#305) existed because no surface inventory
  recorded that langsmith-class packages require subpath builtins from CJS.
- Nightlies swing and nobody can say which *runtime surface* moved.

## Design: derive, don't annotate

Hand-written annotations rot. The data is already flowing through exactly one
choke point: **the bundler sees every module, every require, every builtin,
every conversion decision**. Instrument there, plus two runtime points.

### Collection points

1. **vfsPlugin resolveId** (bundle.ts) — per package probe, record:
   - builtins resolved through nodeAliasPlugin (name + import kind: esm vs
     require-call vs dynamic-import)
   - deferrals (module not installed — name + importer)
   - builtin deferrals (shim missing — these are the compat-critical ones)
2. **Conversion layer** — per file: was it converted (cjsToEsm), did the UMD
   scan fire, were bare requires statically included, was conversion bailed.
3. **wasm-registry bridging** — wasi asset bridging, webcontainer-fallback
   engagement, registerWasmTool invocations.
4. **Runtime** — exec-time: which shimmed builtins actually got required
   (the module-shim already centralizes this — one counter per builtin),
   cross-realm websocket opens, child_process spawns, worker spawns.

All four are already inside bolo code — the instrumentation is additive
counters in a `__boloUsage` collector on the container global, zero cost when
not read.

### The artifact

Per matrix run, each package result gains a `usage` object:

```json
{
  "builtins": { "fs": "require-call", "fs/promises": "require-call", "http": "esm" },
  "deferrals": ["esbuild"],
  "conversions": { "cjs": 31, "umd": 2, "bare-requires-included": 14 },
  "bridges": ["wasi-assets"],
  "runtime": { "worker_spawns": 0, "ws_cross_realm": false }
}
```

The matrix JSON already flows to /compat — the usage object rides along at
negligible size cost.

### Regression attribution

With usage recorded, regression analysis becomes a join instead of a guess:

- Every runtime PR declares which surfaces it touches (derivable from the
  diff: which packages/wasm-registry, node-runtime-shims, node-web-shims
  files changed, mapped to surface tags in a small static table).
- The control selection problem inverts: instead of hand-picking control
  packages, pick packages whose usage intersects the PR's surfaces — the
  *usage matrix* is the control picker. Packages with zero intersection
  need not be re-run.
- Nightly diffs: when a package flips, the previous run's usage object says
  exactly which surfaces it depends on, and the merged PRs since name the
  suspects mechanically.

### Surface tags (initial)

| Surface | Files | Packages known to exercise |
|---|---|---|
| cjs-conversion | wasm-registry/bundle.ts conversion | fastify, winston, langchain |
| umd-scan | bundle.ts UMD detection | svelte/compiler |
| builtin-shims-subpath | module-shim subpath logic | langsmith (fs/promises) |
| wasi-bridge | wasm-registry wasi assets | rspack, astro chain |
| ws-cross-realm | runtime ws bridging | vite (HMR), socket.io lane |
| snapshot-transfer | bundle-offthread | astro, nuxt, vite (big trees) |

This table starts small and is validated by the derived data — where the
table and the data disagree, the data wins.

## Implementation order

1. `__boloUsage` collector + bundler instrumentation (points 1-2) — one PR,
   no consumer yet.
2. Matrix runner reads the collector after each probe into the result JSON —
   /compat schema addition, additive only.
3. Runtime instrumentation (point 4).
4. Control-picker tooling: `bin/controls.js <pr-diff>` → package list. This
   is the piece that makes regression checking cheap enough to run per-PR
   instead of per-nightly.
5. Nightly usage-diff report: surfaces exercised by flipped packages vs
   surfaces touched by merged PRs, posted into the nightly issue/summary.

## Non-goals

- Not a coverage metric for the shims themselves (that is the census).
- Not per-package manual annotations — anything hand-written here is a
  fallback for surfaces instrumentation cannot see (e.g. memory ceilings).
