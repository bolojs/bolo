---
title: The bolo Package Toolkit Architecture
description: bolo is the runtime (the node); it needs a toolkit (the npm) — modern-standards package management plus the wider toolchain surface, alias-compatible with npm/pnpm/bun.
---

# The bolo Package Toolkit Architecture

Status: design, 2026-12-05. Trigger: user directive — bolo is the runtime
like node; it needs a toolkit like npm but modern, aliasing npm/pnpm/bun and
exploring beyond-package-management functionality (unjs/upm, aube, nubjs,
bun-style toolchain).

## Framing

Node's tragedy is that npm the registry client, npm the CLI, and npm the
script runner are one monolith that accreted for a decade. The modern
toolkits — bun, and the unjs/upm-class explorers — show the shape users
actually want: one binary, fast, that manages deps AND runs scripts AND
links bins AND understands workspaces, with the package-manager commands
being one surface among several.

**Platform scope (2026-12-05 directive): `@bolojs/pm` is a separate package
in this monorepo — not a separate repo — and is dual-platform by design.**
The same engine runs in the browser container (vfs + fetch backend) AND on
plain Node (node:fs + node:https backend), so users can manage server
projects with it too — the nubjs/upm/aube ambition, without leaving the
monorepo. Concretely that means every piece of engine machinery takes its
filesystem and network through injected interfaces — never a bare `fs` or
`fetch` global — and the package ships two entrypoints: `./node` (server)
and `./browser` (in-container), sharing `./core`.

bolo's position is unique: our toolkit runs **inside the browser container**
against the vfs, with zero native binary availability, and — the wedge no
incumbent can copy — it installs faster than native npm on warm paths
(measured: ~1ms warm re-install vs npm's 250-440ms, cold 0.66-0.91x wall
clock). The toolkit is where that speed becomes a user experience.

## What exists today (packages/npm)

- registry resolution + tarball extraction (streaming since #287)
- virtual store + lockfile write/replay + lifecycle scripts
- peer-dep auto-install (npm v7+ semantics, #265)
- npm-in-browser: the real npm CLI compiled to run in-container

What is missing is not machinery — it is the **product surface**: the
toolkit CLI, the aliases, the non-install verbs.

## The one-implementation hypothesis (2026-12-05, adversarial POV)

Hypothesis: pm has ONE implementation for both server and browser. bolo IS
the compat layer — the Wine model: pm written once against Node semantics
runs in-browser because bolo emulates them. The browser-tuning escape valve
is a **bolo SDK** pm can optionally hook — the way bun/pnpm use Rust on
server — potentially including WASM acceleration (which the wasm-registry
machinery already knows how to load).

Adversarial reads, to be tested rather than assumed:

1. **Wine-model perf risk** — the warm-install win (~1ms measured) depends
   on vfs-native behavior, not posix emulation. A pure-compat browser path
   that treats the vfs as "just a filesystem" may lose exactly the edge that
   makes the toolkit worth using. Measure before committing: install
   benchmark through the pure-compat path vs the tuned path.
2. **SDK-as-second-surface** — optional hooks keep one codebase while
   allowing divergence where it pays, but the SDK itself becomes a compat
   surface to maintain and version. Mitigation: the SDK is narrow by
   contract — store layout, tarball extraction acceleration, cache
   sharing — and everything outside it MUST work unhooked.
3. **WASM tuning overlaps existing machinery** — the wasm-registry already
   loads toolchain WASM in-browser; the tuning layer may be mostly built.
   Conversely on server, WASM tuning competes with just using native — the
   value there is portability (no per-platform binaries), not speed.

## Platform abstraction audit (step 0, 2026-12-06)

Inventory of the current engine's platform coupling, measured against the
dual-platform goal (browser + Node backends):

- **fetch is universal** — package-manager.ts already uses global fetch with
  AbortSignal timeouts; no node:https coupling exists. No work needed.
- **memfs is pure JS** — the store layer builds on createFsFromVolume, which
  runs identically in Node. No work needed for correctness; a Node backend
  may still prefer real node:fs for the performance path (the SDK-hook
  surface, not a rewrite).
- **VfsBus is THE coupling point** — package-manager.ts and virtual-store.ts
  import `@bolojs/fs` types directly. The Node backend needs an adapter
  implementing the same hot/cold surface over node:fs (or a reduced
  single-layer variant — the hot/cold split exists for OPFS persistence,
  which a server install does not need). This is the step-1 extraction:
  define the minimal fs interface the engine actually consumes
  (read/write/mkdir/symlink/readlink/exists), implement it over VfsBus in
  pm-browser and over node:fs in pm-node.
- **@bolojs/lockfile** — internal and platform-agnostic already.
- **esm.sh fallback** — network-only, works on both platforms.

Conclusion: the engine is closer to dual-platform than the architecture doc
assumed — the only hard extraction is the fs interface. This supports the
one-implementation hypothesis: the compat surface pm needs on browser is
narrow, and most of it already exists as the vfs.

## Architecture: `@bolojs/pm` (working name)

Three layers, matching the repo's shim-factory conventions:

```
pm-cli        the verb surface — install/add/remove/run/exec/pm itself
  │           alias-compatible: `npm i`, `pnpm add`, `bun install` all parse
pm-core       the engine — resolution, store, lockfile, lifecycle, linking
  │           over INJECTED fs/net interfaces, zero platform imports
pm-node       node:fs/node:https backend — server projects, nubjs/upm/aube lane
pm-browser    vfs/fetch backend — the in-container engine (today's machinery)
bolo runtime  vfs, exec realms, shims — unchanged, no reverse dependency
```

### Layer 1: verbs beyond install

| Verb | What it means in-container | Prior art |
|---|---|---|
| `pm install/add/remove` | exists in engine; needs CLI surface | npm/pnpm/bun |
| `pm run <script>` | package.json scripts through the exec realm | npm run, bun run |
| `pm exec <bin>` / `pmx` | run a package bin without installing (npx/bunx) | npx, bunx |
| `pm link` / bin linking | node_modules/.bin population + shimmed shebang execution | pnpm |
| `pm workspaces` | monorepo install hoisting — the repo itself is the testbed | pnpm workspaces |
| `pm update/outdated` | lockfile-aware version bumping | npm outdated |
| `pm cache` | the warm-path store is already effectively this; expose it | bun install --cache |
| `pm init` | scaffold package.json (+ templates later) | npm init, bun init |
| `pm audit` | honest lane-B: needs advisory DB access design; document until then | npm audit |

### Layer 2: alias compatibility

The parse layer accepts the union of npm/pnpm/bun command shapes — they are
95% overlapping with real divergence in flags (`--save-dev` vs `-D`,
`--frozen-lockfile` vs `--immutable`). The right semantics: **parse into one
intermediate representation, reject nothing silently** — a flag we do not
implement yet errors loudly with the tracking issue, never gets dropped.

This is also where `aube`/`nubjs`-class exploration lands: those projects
ask what install means without a node_modules tree at all (URL imports,
content-addressed stores). Our virtual store is already content-addressed
in effect — the exploration is whether `pm` can expose import-maps or
URL-pinning as an alternate resolution target. Lane: research first, no
commitment.

### Layer 3: the benchmark surface

Install speed is our killer feature and currently lives in a test script.
The toolkit owns it as a product surface: `pm bench` runs the install
benchmark battery (tiny/small/medium trees, cold/warm) and emits the same
numbers the webcontainers-parity doc quotes. Every toolkit PR runs it —
install regressions are compat regressions.

## Relationship to npm-in-browser

npm-in-browser stays as the compatibility escape hatch — real npm semantics
for packages that introspect npm itself. `@bolojs/pm` is the default UX.
They share the engine, not the CLI: npm-in-browser keeps its own argument
parser (it IS npm), pm gets the modern multi-alias one.

## Implementation order

0. Platform abstraction: audit packages/npm for direct platform coupling
   (fetch usage, vfs assumptions, path semantics) and define the fs/net
   interfaces — the dual-platform hinge everything else hangs on.
1. Extract `pm-core` engine surface from packages/npm as a clean factory-API
   (no CLI deps) — mostly a re-export layering exercise.
2. `pm-cli` minimal: install + run + exec against the harness container —
   measured end-to-end in the compat-harness style.
3. Alias parse layer with loud-reject semantics + the IR.
4. Bin linking + `pm run` scripts (lifecycle machinery exists).
5. `pm bench` productized from the existing benchmark scripts.
6. Workspaces — validated against the bolo monorepo itself in-container.
7. Research lane: aube/nubjs/unjs-upm resolution models → census section.

## Non-goals

- Not a registry implementation (registry.npmjs.org is upstream; a mirror/
  cache is an operations question, not toolkit scope).
- Not replacing npm-in-browser — the compat hatch stays.
