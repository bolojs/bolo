---
title: Node compatibility census and divergence ledger
description: pyscriptc-inspired compatibility tracking for bolo's Node runtime.
---

# Node compatibility census and divergence ledger

Bolo should treat Node/libuv as the behavioral oracle without binding itself to Node's implementation. The model is deliberately similar to pyscriptc's CPython census: measure behavior by workflow-relevant semantics, pin accepted divergences, and make every remaining failure either a regression or an explicit ledger entry.

## Existing foundation

- `tests/differential/process-programs.ts` generates timer/process programs.
- `tests/differential/run.ts` executes real Node as oracle and bolo in Chromium as subject.
- `tests/differential/regressions/` pins minimized programs with expected Node output.
- `docs/internal/process-divergences.md` is the divergence ledger for inherent browser/oracle differences.

## Census lanes

Add probes in this order; each lane needs an oracle fixture, a browser execution, and either a pass, a regression pin, or a `BOLO-DIV-*` ledger entry.

1. **Event-loop phase census** — timers, immediates, nextTick, promise jobs, ref/unref, intervals, close callbacks, worker/child/server handles.
2. **Module-evaluation census** — top-level await on timers/immediates, pending module evaluation with refed handles, synchronous throw interaction, circular ESM/CJS interop. `tla-timer.mjs` is the first pin: Node runs the loop while the entry module is still evaluating.
3. **Filesystem census** — stat/lstat/realpath options, throwIfNoEntry, symlinks, file types, watchers, atomic rename, temporary files, large/binary IO.
4. **Package-resolution census** — exports/imports/browser fields, extension probing, self-references, nested node_modules, CJS/ESM interop, optional peer dependencies.
5. **Network/server census** — listen/connect lifecycle, upgrade/WebSocket, keep-alive, backpressure, DNS failure shape, external fetch where policy permits.
6. **Toolchain workflow census** — upstream Vite, Vitest/Jest, TypeScript, ESLint/Biome, npm scripts, backend frameworks. These consume the primitive lanes and should rarely be the first place a primitive incompatibility is discovered.

## Operating rules

- A primitive failure must be minimized before it is documented or fixed; integration failures are not ledger entries by themselves.
- Accepted divergence needs a browser-platform reason and a `BOLO-DIV-*` entry. Everything else is a bug or an unimplemented lane.
- Census probes should run nightly. Regression fixtures run in CI once browser startup cost is acceptable.
- `/compat` should expose lane status separately from npm-package matrix results, so users can distinguish runtime semantics from package-specific interop.

## Current lesson

The real-Vite spike exposed a module-evaluation event-loop deadlock. That class of bug belonged in lane 2, but the existing generator only produced CommonJS programs and therefore had no top-level-await coverage. The fix is tracked by `tests/differential/regressions/tla-timer.mjs`; expanding that lane is the immediate census spike.

## 2026-12-02 real-Vite workflow census update

In-browser upstream-vite probe results (apps/compat-harness/probes/real-vite):

| workflow | status | blocker class |
|---|---|---|
| TS+CSS build | PASS | — |
| react build | PASS (with explicit transitive deps) | npm installer does not pull transitive deps (`scheduler`) |
| vue build | PASS (2026-12-02 later) | fixed by exports-map resolution + realpath canonicalization + flat hoisting |
| svelte build | FAIL — wedge root-caused to napi async-work pool in the unpatched rolldown 1.3.4 binding (see handoff); fix in flight on `fix/rolldown-134-async-pool` |

Resolved since first measurement:
- exports-map resolution implemented in module-shim (require/node/default
  conditions, sugar, exact subpaths, star patterns, encapsulation);
  require.resolve resolves bare specifiers through the same walk.
- module paths canonicalized through realpath before resolution (Node
  default; makes symlinked stores work).
- .json requires compile as data, matching Node.
- npm installer hoists transitive deps flat into top-level node_modules so
  bundler resolvers without realpath canonicalization (rolldown WASI)
  resolve them; explicit transitive-dep specs are no longer needed.
- harness exec ceiling is now per-page overridable; BUNDLE_TIMEOUT_MS is
  180s for first-run toolchain bundling.

New census candidates:
- exports-map resolution in `createRequire`/`require.resolve` — modern
  exports-only packages are unresolvable through the CJS shim even when
  installed correctly.
- npm installer transitive-dependency walking for explicit install specs.
- memory/time budget for large toolchain bundles (90s BUNDLE_TIMEOUT_MS is
  now the ceiling; svelte exceeds the memory budget before it).

Additional lanes (2026-12-02 evening):

| workflow | status | blocker class |
|---|---|---|
| backend SSR build (vite build --ssr, node target) | PASS | — |
| unplugin virtual-module plugin | PASS (2026-12-02 later) | fixed: bundler now rewrites `import.meta.dirname`/`import.meta.filename` (Node 20.11+) alongside `import.meta.url` |

## npm-matrix interop lanes (measured 2026-12-03, post-#229)

| package | lane status |
|---|---|
| zod | PASS in-browser probe (was matrix-fail before the exports-map/realpath/hoisting fixes) |
| yup | PASS — fixed by native CJS interop (#237) + object-literal keys (#236) |
| semver | PASS (2026-12-03, #237) — was circular-require init failure in `__bc_cjsNs`; fixed by native CJS interop |
| sucrase | PASS (2026-12-03, exit 0 in-browser) |

## 2026-12-03 off-thread bundling census update

The bundling wedge investigation produced several durable compatibility findings:

**Event-loop/threading lane additions:**
- `Atomics.wait` throws on the browser main thread regardless of cross-origin isolation and can block forever in nested workers when the nested boot fails — both produce identical silent-wedge signatures. Node-reference behavior (concurrent loop during module evaluation) is the safe execution model; bundling and other heavy WASM work belongs in dedicated top-level workers where blocking synchronization is legal.
- Worker-message lifecycle: module workers silently drop messages posted during evaluation in practice (spec says queue); ready-handshake plus ack/repost is the reliable pattern. Lifecycle messages must be discriminated from result messages — a host that treats the handshake as a result terminates the worker and black-holes the channel (the actual root cause of a multi-day investigation).

**Interop lane additions (measured via npm matrix):**
- Function-valued builtin shims (`events` IS `EventEmitter`) carry exports as own properties; any serialization/remote-projection layer must preserve them, including primitive-valued keys (`errorMonitor` is a symbol).
- Class identity must survive projection when downstream logic probes `isClassValue` — legacy `util.inherits` consumers (winston, light-my-request, readable-stream) depend on `Ctor.call(this)` working, which real ES classes reject. Node itself keeps these constructors function-style deliberately; the compat wrapper `__bc_callCompat` mirrors that.
- `http.ServerResponse` in Node is a function constructor, not a class — verified empirically against Node 24 (`http.ServerResponse.call({}, {})` does not throw).


## 2026-12-03 late: export conditions, websockets, and wasi-artifact lanes

**Export-condition semantics (root cause class, fixed in #250).** Node always applies the `node` condition and never the `browser` condition when resolving `exports` maps. The resolver historically preferred `browser` above all — any package routing `browser` to a stub served the stub into server-side bundles. Canonical case: `ws` — `exports['.'].browser` is a throwing one-function module ("ws does not work in the browser"), exactly what bundled programs received. The same applies to the `browser` *field* (string main override and object remap): Node ignores it entirely; the builtins the object form swaps out are already shimmed natively, so honoring it is strictly wrong for a Node emulator. Corrected priority: `[node, worker, import, require, module, browser, default]` — browser survives only as a last resort for packages publishing no other branch. `platform: "node"` on the rolldown invocation was evaluated and dropped: it changes rolldown's interop codegen (`__exportAll` runtime helper goes missing in fastify's tree) — resolution-side fixes are sufficient.

**In-container networking already looped back.** `http.createServer` + client in the same realm round-tripped before this work — the HTTP layer dispatches synthesized request/response objects in-realm rather than parsing TCP bytes. What websockets needed was the byte-stream duplex underneath.

**HTTP upgrade + in-memory socket pairs (#251).** WebSocket servers take over the raw socket after upgrade; a synthesized object model has no bytes to hand over. `socket-pair.ts` implements connected duplex endpoints (writes on one readable on the other over macrotask delivery, half-close/destroy propagation). Server side: `Connection: Upgrade` + an `upgrade` listener routes the request out of the request/response cycle into Node's `upgrade` event with the pair's server end. Client side: the raw response head is accumulated off the client end; a 101 emits Node's client `upgrade` (socket + overflow as head), anything else becomes an ordinary response (how `ws` surfaces `Unexpected server response: <code>`). Measured end-to-end in-browser with real `ws@8`: server constructs, client connects, frames echo (`WS_ROUNDTRIP echo:ping`) — the webcontainers bridging model with no relay. Same-realm only; cross-realm (preview iframe ↔ in-container server) needs the MessageChannel/SW layer and is the documented follow-up.

**rspack investigation.** `@rspack/browser` is real and architecturally aligned (memfs + emnapi wasi-worker + `@napi-rs/wasm-runtime`). In-container it fails at import with `Failed to fetch`: the WASI asset (`rspack.wasm32-wasi.wasm`) loads via URL fetch, and inside the container there is no vfs-backed URL for it — the same asset-loading class as lightningcss-wasm (fixed there with a self-initializing virtual wrapper). General fix direction: a vfs-asset URL bridge (module emission rewrites `new URL('./x.wasm', import.meta.url)` patterns to sw-sandbox URLs serving vfs content), which would benefit every WASI-artifact package uniformly.

**parcel investigation.** `@parcel/rust` publishes only napi platform binaries — no wasm32 artifact. `@parcel/css-wasm` exists but is CSS-only (superseded by lightningcss). `@parcel/watcher-wasm` exists (watching only). repl.parceljs.org proves browser parcel is possible but its artifacts are unpublished — lane-C upstream-blocked; the contribution lane is publishing wasm32 targets, tracked in parcel discussion 4738.

## 2026-12-03 rspack lane: vfs-asset URL bridge

`@rspack/browser` fails to import in-container with a bare `Failed to fetch`.
Two upstream asset references assume `import.meta.url` is fetchable:

1. `fetch(new URL('./rspack.wasm32-wasi.wasm', import.meta.url))` at module
   top level (the 28MB WASI artifact). Proven fix direction: the module first
   reads `globalThis.RSPACK_WASM_URL`, and setting it to a blob URL built
   from the vfs bytes (`fs.readFileSync` of the installed artifact) gets the
   import past the fetch — measured in-browser. `bundle.ts` therefore rewrites
   the URL expression at bundle time into exactly that blob construction
   (rspackWasmUrlPlugin), since hoisting makes it impossible for any consumer
   or wrapper module to set the global before evaluation.
2. the async-work pool bootstraps a classic worker via
   `importScripts(new URL('./wasi-worker-browser.mjs', import.meta.url))` —
   same unreachable-asset class; the plugin blob-urls that entry from vfs
   bytes the same way.

After the wasm URL is fixed, the next blocker is `worker.once is not a
function` from the emnapi/napi-rs worker management chain — the browser
Worker objects it spawns lack the node-style EventEmitter-ish `.once` it
uses. That is the same nested-wasi-worker class as the rolldown wedge
investigation (see vite-build-handoff.md); unlike rolldown, rspack has no
patched-for-bolo runtime chain yet.

Scoring note: rspack is currently 0% (FAIL) — the probe never reaches a
passing feature. Once the worker chain is bridged it should convert to
FEATURE-line partial scoring like pug.

## 2026-12-03 parcel adversarial scan

- `@parcel/css-wasm` no longer exists as such: parcel's css transformer was
  donated and renamed **lightningcss** — which already passes in bolo through
  the lightningcss-wasm self-initializing wrapper (#229). That entire slice
  of parcel's value proposition is therefore already covered.
- `@parcel/wasm` does not exist on npm; parcel core is a napi-rs Rust native
  addon with no published wasm32-wasi binding. The official REPL
  (repl.parceljs.org, discussion #4738) is a bespoke browser build of the
  Rust workspace, not a consumable artifact — the same lane-C class as
  rspack pre-`@rspack/browser`. Unlike rspack there is no upstream artifact
  to bridge; support would mean building parcel's Rust workspace to
  wasm32-wasi ourselves (upstream-contribution-scale work) or running the
  native core through a relay — both documented as lanes, neither cheap.
- Near-term honest scoring: parcel stays 0% FAIL with the reason documented
  (no upstream wasm artifact), distinct from rspack which HAS an artifact
  and now imports (partial once compilation unblocks).

## 2026-12-03 evening: the wasi-thread wedge — root cause found and fixed

The generalized in-container wedge for napi-wasi consumers (rspack compile,
and the same class implicated in svelte/jest lanes) is **root-caused and
repaired** (PR #265):

- Plain-browser isolation repro (same-origin static serving, COOP/COEP):
  `@rspack/browser` compiles a trivial entry in seconds — on the main thread
  AND inside a nested module worker. Nesting depth and upstream are both
  exonerated; the wedge was bolo-specific.
- Mechanism: bolo's process shim exposes `process.versions.node` (correctly —
  bolo emulates Node), so emnapi's `ENVIRONMENT_IS_NODE` is true and it takes
  Node code paths. In those paths it listens with `worker.on('message', fn)`
  expecting node `worker_threads` semantics — listeners receive the RAW
  posted value — while DOM `addEventListener` delivers a MessageEvent
  wrapper. emnapi normalizes exactly this difference internally
  (`ENVIRONMENT_IS_NODE ? e : e.data`), so a naive event-forwarding shim
  double-wraps every handshake payload and the wasi spawn handshake never
  completes: no throw, no CPU, unsettled promise — the exact wedge signature
  from the rolldown investigation.
- Proof: plain browser + `process.versions.node` + naive shim → identical
  wedge; same + raw-data shim → compile completes.
- Fix: process realms install `.on/.once/.off` with raw-data delivery plus
  no-op `ref/unref` on `Worker.prototype` (node-process-worker.ts).
- Measured: `RSPACK_PASS` — `@rspack/browser` end-to-end compilation in the
  probe exec realm.

Open question for the historical record: whether the original rolldown
bundling wedge (#242 era) was this same mechanism — the off-thread bundling
architecture is correct regardless, but the shim may have repaired the
underlying cause; not worth re-litigating since the architecture also gives
main-thread isolation.

Other findings this cycle:
- rspack probe compile completes with `output:false` — compilation succeeds
  but the probe's dist verification disagrees; refine the probe.
- `@sveltejs/vite-plugin-svelte` install in-container misses vite's
  optional/peer chain (esbuild, yaml warnings) — recheck now that peer
  auto-install landed; the lane needs a fresh measurement.

## AI/ML lane scan (2026-12-03)

- **@tensorflow/tfjs** — matrix lane added, passes 5/5 features including a
  real `model.fit` training run in-browser. The canonical pure-JS/wasm ML
  library is fully supported.
- **Grain** — `@grain/runtime` exists on npm at 0.3.0 but is the pre-rewrite
  runtime (2021-era); modern Grain ships a native compiler binary. Lane-B:
  probe the 0.3.0 runtime for the interpreter API, but the honest modern
  distribution has no browser-consumable artifact.
- **burn** — Rust framework compiled per-project to wasm; the npm package
  named `burn` is an unrelated library. No consumable artifact — lane-C.
- **jax-js** (ekzhang/jax-js) — GitHub-only research project, not published
  to npm. Could be vendored; lane-B research spike.
- **shader-slang ML** — research-grade WASM playground, no consumable npm
  distribution. Lane-C.

## Benchmark harness (2026-12-03)

`apps/compat-harness/probes/bench/` — shared workload programs timed on
native node vs in-container. First measurement (cold, single-run, noisy):

| workload | native | bolo (in-container) | note |
|---|---|---|---|
| compute-fib(28) | 3ms | 3ms | pure compute runs at native V8 speed |
| fs-write-read (200×4KB) | 6ms | 65ms | vfs/shim cost ~10x — the real signal |
| string-json | 225ms | 99ms | noisy micro-benchmark, needs iterations |
| per-exec overhead | — | ~1.1s | bundling+boot cold path per exec |

The harness measures workload-internal wall time plus total exec cost.
Needs warmup iterations and statistics before publishing conclusions.

## jest JSON_PARSE lane analysis (2026-12-03)

The matrix's last genuine failure. Findings:

- 7-10 identical `[JSON_PARSE] expected value at line 1 column 1` errors,
  rolldown emitting no module paths for any of them.
- File bytes verified byte-identical in-vfs vs upstream for other lanes;
  no zero-length or malformed .json files exist in jest's upstream tree.
- vfsPlugin already validates JSON before handing it to rolldown — yet
  **zero .json modules flow through vfsPlugin.load during the jest bundle**
  (measured by instrumentation), while other packages' json imports do.
  The failing inputs bypass the plugin entirely: rolldown's internal
  resolver/fs layer reads them, and that read plausibly yields empty
  content through the WASI memfs bridge.
- `@babel/core` optionally requires `@babel/preset-typescript/package.json`
  (absent peer) inside try/catch — correctly handled by the missing-module
  stub, not a parse-error source.
- Even past this wall, jest is inherently the deepest lane: test execution
  needs worker farms and `node:vm` script compilation — honestly lane-B
  regardless of the JSON class outcome.

Next entry point: instrument rolldown's internal resolution by patching
the wasm bridge's fs callbacks to log read paths+lengths, or reproduce
the empty-read against `@rolldown/browser` standalone with a memfs-only
tree.

## rspack lane state (2026-12-03)

`@rspack/browser` imports fully in-browser since #262/#265 (78 exports, WASI
artifact instantiated, memfs working) — a generalized napi-wasi-in-container
fix class. Compilation is the remaining wall, and its blocker evolved:

- pre-#265: silent nested-wasi-thread wedge (handshake never completing).
- post-#265: `fatal runtime error: current thread handle already set during
  thread spawn` — an emnapi thread-model abort. The worker-semantics fix
  that made handshakes complete also means the spawn path now runs far
  enough to hit emnapi's single-thread-handle invariant: the exec realm is
  itself a worker (a "thread" in emnapi's model), and rspack's pool spawn
  collides with the handle registration. This is a real incompatibility in
  how emnapi models nested thread spawns inside worker-hosted realms, not a
  bolo shim gap — same class upstream consumers hitting nested wasi-threads
  in browser workers would face.

Next entry points: patch emnapi's thread-handle registry to tolerate
re-spawn on an already-registered thread (upstream-able), or investigate
whether rspack can run its pool size to zero (single-threaded compile) the
way rolldown's async-pool patch did for the bundler wedge.

The matrix entry still probes `@rspack/core` (native binding, honest skip);
the browser-consumable surface is `@rspack/browser` and deserves its own
FEATURE-scored entry once compilation unblocks. rsbuild depends on
`@rspack/core` native directly — no browser artifact, lane-C documented.

## jest JSON_PARSE lane — deepened analysis (2026-12-05)

The 7 identical `[JSON_PARSE] expected value at line 1 column 1` errors
carry no file context from rolldown. Instrumentation evidence gathered:

- 32 json files load through the plugin hook during the jest-tree bundle,
  all logged with valid content shape (start `{`, normal lengths,
  including every `@unrs/resolver-binding-*` platform package.json). The
  hook validates with JSON.parse before handing contents to rolldown's
  native serde_json — none of the 32 is corrupt.
- The failing 7 therefore bypass the plugin load path. Prime suspect:
  rolldown's internal resolver reading package.json files through its own
  fs channel (wasi-fs → node:fs shim → vfs) rather than the plugin — but
  that channel works for every other passing package, so jest's graph
  must hit a distinct variant (virtual-store symlinked package.json
  layout is the remaining candidate: link-target text as content would
  produce exactly a column-1 parse failure).
- vfs-read instrumentation inside the bundling worker never fires for
  matrix probes — exec bundling does not use the off-thread worker path
  (worker exists for production bundling), so matrix probe bundling is
  main-thread.

Lane remains B (deep): even past the parse wall, jest needs worker farms
and node:vm. ROI decision: documented here; higher-value lanes first.

## 2026-12-06: importer-aware export-condition ordering (#359/#360)

The 2026-12-03 condition-priority fix ordered `import` before `require`
unconditionally — correct for import edges, wrong for require() edges.
Dual packages can differ in export SHAPE across branches, not just module
system: `ws`'s import branch (`wrapper.mjs`) exports `WebSocketServer` but
no `Server`; its require branch (`index.js`) assigns
`WebSocket.Server = WebSocketServer`. engine.io's `require("ws").Server`
therefore only resolves through the require branch — the unconditional
import-first ordering handed CJS importers the wrong-shaped branch and
`new this.opts.wsEngine()` threw "not a constructor", killing socket.io's
Server construction end-to-end.

Fix: `REQUIRE_CONDITIONS` ordering (require before import) applied when the
resolution edge is require-kind — derived from rolldown's
`options.kind === "require-call"` at the resolveId hook, and inherently
true for the CJS-conversion resolution callback. Verified: socket.io passes
in-container (server constructs, engine present, namespaces); winston,
zod, fastify, ws, mocha, lodash-es, inquirer controls unchanged.

Diagnostic note: the empty-selection trap (`--packages` filtering to zero
entries) repeatedly masqueraded as a harness wedge for socket.io — it was
never in the matrix. Any measurement yielding `packages: []` means the
entry is absent, not that the harness wedged.

## 2026-12-06: bundling scaling profile — the wall is not in the core pipeline

Synthetic scaling measurement (driver: `apps/compat-harness/scaling-profile2.mjs`,
fresh harness page per run, chained ESM modules with ~1.5kb bodies):

| modules | wall ms | marginal ms/module |
|---|---|---|
| 100 | 1835 | — |
| 400 | 2579 | ~2.5 |
| 800 | 3128 | ~1.9 |

Subtracting the fixed exec overhead (~1.5s worker boot), marginal cost is
**linear at ~2ms per module** — no quadratic blowup in the resolve/convert/
link pipeline for plain ESM chains. The svelte scaling wall therefore is not
the core bundling machinery: suspect instead (a) the cjsToEsm regex rewriting
on large CJS inputs (svelte/compiler is a dominant UMD shape), (b) memory
pressure in the conversion worker rather than time, or (c) the vite
dev-server path rather than the harness bundle path. The next profiling step
should measure conversion time per module type (ESM vs CJS-converted) and
heap usage across the run — module count alone does not reproduce the wall.

Follow-up series same day — the wall is not time anywhere in the harness
bundle path:

| measurement | result |
|---|---|
| CJS-converted chain, 100→800 modules | marginal ~2.3ms/module — same as ESM |
| single CJS file, 100kb→2MB | marginal ~0.28ms/kb, 2MB converts in ~500ms |

cjsToEsm regex rewriting scales linearly with file size too. Since the
original census note says svelte exceeds the **memory** budget before the
time budget, the wall is almost certainly heap pressure in the bundling
worker under real-toolchain load (many large converted modules resident at
once) or the vite dev-server path — not CPU time. Next profiling step:
measure heap across a large conversion run (performance.memory series in
the bundling worker) rather than wall time.

Heap first pass (same series extended to n=2000): time stays linear even at
2000 modules (4727ms, ~2.2ms/module) — the time dimension is ruled out
completely. Main-thread heap stays flat at 73MB regardless of scale, but
that measurement is inconclusive by construction: production bundling runs
in a dedicated worker (#242), so main-thread `performance.memory` cannot
see conversion pressure. The honest next step is worker-side heap capture —
the bundling worker reporting `usedJSHeapSize` post-bundle across a
real-toolchain run (svelte/compiler scale). Until that measurement lands,
the "memory wall" hypothesis is untested rather than confirmed.

Scaling-wall closure (same day): crash-test scaling — n=2000 succeeds in
6.5s, n=4000 succeeds in 10.1s, still ~2.5ms/module linear, no memory
failure at any point. **There is no memory wall in the harness bundling
path up to 4000 chained modules.** Combined with the flat main-thread heap
and the linear conversion-cost measurements, the svelte wall is definitively
NOT in the core bundling machinery (resolve/convert/link) nor in harness
exec bundling — it is specific to the vite dev-server pipeline (svelte's
own compile step, plugin chain, or dev-server module graph) or to the
real-toolchain mix of many large CJS conversions resident simultaneously.
Future profiling belongs in the vite-dev-server lane, not here.

## 2026-12-07 — version-split resolution cured; conversion lane rescoped

Two bundler-level root causes fixed this cycle, each covering a package
class rather than an instance:

1. **Symlink-preserving bundling snapshot** (#390, fixed in #391). The vfs
   snapshot materialized symlinks as content copies, collapsing the
   pnpm-style multi-version store semantics — wrong-version hoisted copies
   shadowed correct per-package sibling edges. Measured with clipboardy:
   run-jxa@3's execa edge bound to execa@9 instead of execa@5. The snapshot
   now carries links as edges and the worker vfs resolves them; execa@9
   itself then passed end-to-end including real process execution,
   closing #343 (the hanging-probe residual was resolution corruption in
   execa's version-sensitive edge tree, not stream integration).

2. **Bare `import.meta` file-schemed clones** (#396, fixed in #397).
   Packages receiving `import.meta` wholesale (meow's `importMeta` option)
   saw blob:/http: URLs and died in fileURLToPath. Bare references now
   rewrite to clones with the synthetic file: URL.

**Conversion-lane rescope** (#349): breadth probing with careful attention
to upstream API drift narrowed the true gap considerably. content-type,
cookie, statuses "failures" were probe-authoring errors — modern versions
are pure-ESM or renamed their exports, and real Node rejects the old
shapes identically. The genuine remaining instances:
- **typescript**: factory-assigned API surface (ts.X inside IIFEs)
  invisible to static detection — needs runtime export enumeration.
- **iconv-lite**: lazy-conditional requires plus exports-object mutation
  across the interop boundary — encodings table never materializes.
- **statuses@2-style** prop-assignment-to-local-identifier shapes: matches
  real Node behavior (named imports fail upstream too) — NOT a gap.

Matrix at 267 entries. execa real-exec verified: `execa('echo')` promise
settles with correct stdout, async and sync — significant for the agent
verification-loop vertical.
