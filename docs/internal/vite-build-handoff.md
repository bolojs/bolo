---
title: Real upstream Vite build handoff
description: Ownership evidence, pipeline state, and next blockers for the in-browser upstream vite lane.
---

# Real upstream Vite in bolo — `vite.build()` handoff

Status as of 2026-12-02, branch `spike/real-vite-wasm` (PR #228).
Audience: the agent continuing the real-Vite POC toward a passing production build.

## Verdict on the `ViteBuildImportAnalysis` blocker: bolo-side, not upstream

The failure

```
Failed to convert builtin plugin 'ViteBuildImportAnalysis': InvalidArg,
Missing field `optimizeModulePreloadRelativePaths`
```

was **not** an upstream rolldown WASI/WASM bug. It was a version-coupling bug
in our own harness seam. Evidence:

1. **The field really is absent at runtime.** An `options` hook injected into
   the build printed the native plugin object just before conversion:

   ```
   NATIVE_PLUGIN_INSPECT [{"name":"builtin:vite-build-import-analysis",
     "keys":["name","_options","enforce"],
     "optionsKeys":["preloadCode","insertPreload","renderBuiltUrl","isRelativeBase"],
     "optimizeType":"undefined"}]
   ```

   So rolldown was correctly reporting a genuinely missing field — no
   serialization/structured-clone loss on our side.

2. **vite 8.4.1 legitimately does not pass the field.** The earlier inspection
   that showed `optimizeModulePreloadRelativePaths: false` in the plugin
   constructor site was read from the *host* vite 8.1.5
   (`apps/compat-harness/node_modules/vite`), not from the vite 8.4.1 the probe
   actually installs inside the container. vite 8.4.1 depends on
   `rolldown ~1.3.4` (`npm view vite@8.4.1 dependencies`) and its dist no
   longer passes `optimizeModulePreloadRelativePaths` — the field was dropped
   upstream because newer rolldown made it optional/removed it.

3. **Standalone upstream repro passes.** Running `@rolldown/browser` directly
   in a plain browser page and in a plain Web Worker (no bolo involved), with a
   manually populated memfs input, completes `rolldown()` + `bundle.write()`
   both with and without `viteBuildImportAnalysisPlugin`. Repro scripts:
   `/tmp/repro-rolldown-plugin.mjs`, `/tmp/repro-rolldown-worker.mjs`
   (session scratch; recreate from this doc if gone).

4. **Matching versions eliminates the error.** The harness alias
   `@rolldown/browser-vite` had been pinned to `npm:@rolldown/browser@1.1.5`
   (correct for vite 8.1.x, wrong for the 8.4.1 under test). After re-pinning
   it to `npm:@rolldown/browser@1.3.4` the conversion error disappears and the
   build proceeds into the real build pipeline.

**Ownership conclusion: ours.** There is nothing to contribute to rolldown
for this failure. The generalizable upstream-adjacent improvement is on our
side: the harness must derive the `@rolldown/browser` version from the
`rolldown` dependency range of the vite version under test instead of
hard-pinning (see "Follow-ups" below).

## Where the build stands now

With `@rolldown/browser@1.3.4` serving the external binding, the real
upstream `vite.build()` inside the browser container gets past plugin
conversion, runs the rolldown build, and fails one stage later in CSS
minification:

```
[plugin vite:css-post]
TypeError: [lightningcss minify] Cannot read properties of undefined (reading 'transform')
    at Module.ne (https://esm.sh/lightningcss-wasm@1.33.0/es2022/lightningcss-wasm.mjs:2:6290)
    at minifyCSS (blob:...)
    at async finalizeCss (blob:...)
```

This is the **same already-documented lightningcss-wasm initialization gap**
we knew about from the npm matrix — see
`apps/compat-harness/src/package-expectations.json` and the comment in
`packages/wasm-registry/src/bundle.ts` above `nativeAddonVariantPlugin`:

> lightningcss → lightningcss-wasm: PASS, but its init() needs an explicit
> wasm URL — the default `new URL('...', import.meta.url)` cannot resolve
> inside the bundled data:/blob: module scope.

The matrix probe works around it in userland by calling
`await init('https://cdn.jsdelivr.net/npm/lightningcss-wasm@1.33.0/lightningcss_node.wasm')`
explicitly. vite internals cannot do that: vite dynamically imports
`lightningcss` for minification and expects the native binding, which needs
no init. Since `nativeAddonVariantPlugin` rewrites `lightningcss` →
`lightningcss-wasm` via esm.sh, the module namespace vite receives is the raw
uninitialized wasm build, so `transform` crashes on uninitialized internal
state.

### Proposed fix direction (next agent)

Make the native-addon variant alias **self-initializing** instead of pointing
straight at the esm.sh module:

- Resolve `lightningcss` to a virtual wrapper module (rolldown plugin
  `resolveId` + `load`) that does, at module scope:

  ```js
  import init, * as api from '<esm.sh lightningcss-wasm url>';
  await init('<absolute wasm url>');
  export * from '<esm.sh lightningcss-wasm url>'; // or re-export named API
  export default api.default;
  ```

  Top-level await in the wrapper is fine because vite imports lightningcss
  dynamically (`await import(...)`) in `minifyCSS`.

- The wasm URL must be absolute. Working candidate (validated in the matrix
  probe): `https://cdn.jsdelivr.net/npm/lightningcss-wasm@1.33.0/lightningcss_node.wasm`.
  Before shipping, decide whether depending on a CDN at runtime is acceptable
  for a zero-server product; alternatives: serve the `.wasm` asset same-origin
  through the harness/registry asset plane (preferred long-term — same-origin
  also sidesteps any future CORS/CSP issues), or inline it.

- Validate first with the existing matrix probe shape
  (`apps/compat-harness/src/package-matrix.json` entry for `lightningcss`)
  and then rerun the real-vite workflow probe below.

- Watch out: vite may also use lightningcss as the CSS *transformer* (not only
  minifier) depending on config; both paths go through the same module import,
  so one fix covers both.

- If self-initializing proves fragile, an escape hatch for the POC is
  `build: { cssMinify: false }` in the probe config — but that validates the
  rest of the pipeline, it is not the compatibility fix. Do both: use the
  escape hatch once to surface any *later* blockers hiding behind CSS, then
  implement the wrapper for the real fix.

## How to reproduce / validate

Harness server (must be running on 5199, same machine):

```bash
cd apps/compat-harness
PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH pnpm exec vite --port 5199 --host 127.0.0.1
```

Probe runner: `/tmp/vite-spike-runner.mjs` (Playwright, boots
`window.__compatHarness`, installs vite@8.4.1 into the virtual container,
executes a probe file inside it, and prints exit code/output/VFS markers).
Probe files from the investigation live in `/tmp/`:

- `/tmp/real-vite-workflow-auto-probe.mjs` — full workflow: upstream
  `createServer()` + `transformRequest` (passes) then `vite.build()` (currently
  stops at lightningcss).
- `/tmp/real-vite-inspect-plugin-probe.mjs` — same plus the `options`-hook
  plugin that printed `NATIVE_PLUGIN_INSPECT`.

Run:

```bash
cd /home/ubuntu/repos/bolo
PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH \
  node /tmp/vite-spike-runner.mjs /tmp/real-vite-workflow-auto-probe.mjs 40000
```

`/tmp` is volatile — if the scripts are gone, the runner pattern is: navigate
to `http://127.0.0.1:5199/`, `await window.__compatHarness` boot,
`exec` the probe as an ESM entry inside the container, and read console output.
The probe fixture is a tiny `/home/harness/vite-poc` app (index.html +
src/main.ts + src/util.ts) written into the VFS by the probe itself.

Success criterion for the next increment: `vite.build()` completes,
`dist/` exists in the host VFS with emitted assets, and ideally the built
output is served/executed in-browser.

## Version-coupling follow-ups

1. **Derive, don't pin.** `apps/compat-harness/vite.config.ts` resolves
   `@rolldown/browser-vite/package.json` to serve the binding same-origin.
   The alias version must track `vite`'s own `rolldown` dependency range
   (`npm view vite@<version-under-test> dependencies.rolldown`). Either resolve
   it dynamically at harness config time or document/update the pairing in one
   place; today it is a hand-maintained pin that silently went stale when the
   probe moved from vite 8.1.x to 8.4.x. This exact class of coupling bug is
   what produced the misleading "missing field" error.

2. The same coupling applies to any other vite-version-sensitive browser
   assets the harness serves (the `rolldown-binding.wasi.cjs` →
   `rolldown-binding.wasi-browser.js` rewrite already handles hash-versioned
   chunk names generically — keep it that way).

## State of the rest of the pipeline (already validated in this branch)

- upstream `vite` import: PASS (~17 s first bundle)
- `vite.resolveConfig(..., 'serve')`: PASS
- `vite.createServer()` full init (plugin `buildStart`, environment listen,
  clean close): PASS — required the event-loop fix in
  `packages/runtime/src/node-process-worker.ts` (`runContinuously` before
  module evaluation; regression pin `tests/differential/regressions/tla-timer.mjs`)
- `server.transformRequest('/src/main.ts')`: PASS — required the lazy
  host-VFS↔rolldown-memfs bridge injected by `rolldownFsBridgePrelude` in
  `packages/wasm-registry/src/bundle.ts`
- `vite.build()`: PASS (branch `fix/vite-build-lightningcss`, PR #229) —
  self-initializing lightningcss wrapper + close-mirrored output;
  `REAL_VITE_WORKFLOW_PASS` markers through `build-ok`
- `vite.build()` react workflow: PASS (`VITE_REACT_BUILD_PASS`) — note the
  npm installer does not pull transitive deps (`scheduler` for react-dom);
  explicit specs work around it
- `vite.build()` vue workflow: PASS (`VITE_VUE_BUILD_PASS`) — needed three
  runtime/installer fixes: exports-map resolution in createRequire,
  realpath canonicalization of module paths, flat hoisting of transitive deps
- `vite.build()` svelte workflow: FAIL — bundler scaling wall (probe bundling
  exceeds 180s); not a compat issue, needs bundler performance work

Known not-yet-done lanes after build passes: HMR/WebSocket behavior, file-edit
synchronization into rolldown memfs for long-lived dev servers, dep
pre-bundling, HTML middleware.

## Svelte-lane wedge: ownership evidence chain (2026-12-03)

The svelte lane was originally mis-characterized as a "scaling wall". Systematic
bisection in this session established:

1. **Not slow-but-finite**: zero CPU across all renderers during the wedge, and a
   600s bundle deadline still produced `bundleEntry timed out — bundler wedged`.
2. **Not content-specific**: a trivial 2.8MB generated module (30k statements, no
   exotic syntax) wedged identically to the svelte compiler chain — but only
   intermittently; a single 2.8MB string literal and 3000 statements both pass
   in ~1.4s.
3. **Not upstream**: standalone `@rolldown/browser@1.3.4` in a plain page worker
   bundles the same 30k-statement module fine, even with bolo's exact options
   (`treeshake: false`, `define`, `sourcemap: hidden`, `inlineDynamicImports`).
4. **The wedge enters `generate()`**: rolldown's `inlineDynamicImports`
   deprecation warning (emitted during output-option normalization inside
   `generate()`) reaches the console in wedged runs, so initialization and
   plugin setup complete.
5. **Smoking gun**: one wedged run surfaced `Atomics.wait cannot be called in
   this context` as a pageerror — the exact failure mode the existing
   `@rolldown/browser@1.3.2` patch was created for: napi async-work pool size 4
   spawns pool workers that die opaquely in cross-origin module-worker context.
6. **Root cause candidate**: `wasm-registry` depends on `@rolldown/browser ^1.3.2`,
   which resolves 1.3.4 — but the async-pool-disable patch only existed for
   1.3.2 (`patches/@rolldown__browser@1.3.2.patch`), so 1.3.4 ran UNPATCHED.
   Fix: `patches/@rolldown__browser@1.3.4.patch` (branch
   `fix/rolldown-134-async-pool`).

### Instrumented findings (2026-12-03, beacons + RSS/CPU watch)

With per-module console beacons (`console` output from the bundling context
reaches Playwright `page.on('console')`) plus per-renderer RSS/CPU sampling:

- Module loading is fast and NOT the problem: 875 modules load in ~0.6s.
  The freeze always happens AFTER the vfsPlugin load phase, inside rolldown's
  rust-side transform/link/render work.
- The freeze point is NONDETERMINISTIC across runs (475, 600, 875-900 modules
  before silence) and the renderer sits at constant RSS with **zero CPU** for
  the full timeout — the WASI worker DIES silently; it is neither slow nor
  live-locked.
- RSS plateaus around the wasm shared-memory commitment (~1GB initial, growing
  toward a ceiling near 2.6GB total renderer RSS in some runs) and releases the
  moment the timeout tears the build down.
- Ruled out experimentally: treeshake on/off (same wedge), hidden sourcemap
  on/off (same wedge), probe content trivially large vs real svelte chain
  (intermittent either way).
- **Upstream `@rolldown/browser@1.3.4` (patched, pool disabled) bundles the
  actual minified single-line svelte/compiler module fine in a plain page
  worker** — and the same content also passed unpatched (pool size 4). The
  worker death is specific to bolo's execution context, not rolldown itself.

### Leading theory for the next lane

Silent worker death with nondeterministic timing in bolo's nested-worker
context (page → RuntimeWorker → napi pool/wasi workers). Prime suspects, in
order: (1) nested worker construction or import.meta.url-derived worker URLs
failing intermittently deep in the nesting chain; (2) wasm memory growth of the
shared memory failing once other agents hold it (grow is fragile for shared
memories), aborting rustland; (3) renderer worker-memory cap in headless
Chrome. Next-lane entry points: capture browser-process stderr/crash logs
(`--enable-logging=stderr` + worker error events) to actually see the death;
retry with `initial` shared memory raised so no growth is needed; test whether
the wedge reproduces with the bundler driven from a top-level page worker
instead of the RuntimeWorker nesting.


## 2026-12-03 — /compat 18% collapse + WebKit clone failure: findings

### /compat collapse (18%)
- The published 22/123 number comes from ONE nightly run (2026-12-01, sha 63a7289
  #224) whose failures are uniform ~30s per-package timeouts — wedge deaths, not
  assertion failures. The publish pipeline then RE-DATED that stale data as fresh
  for 12-02 and 12-03 (history rows for those dates are copies with new dates).
- Local full-matrix run on current main (2026-12-03): ~81% pass mid-run —
  the collapse is not present locally. Failing packages are the known lane-B set
  (webpack, jest, pug, yup, semver, crypto-js) plus nondeterministic 60s-timeout
  wedge deaths (fastify, winston, undici, zod flake).
- The wedge death is nondeterministic per-run: `got` timed out once then passed
  in 1.1s on retry with identical code. It hits mid-size dependency graphs
  probabilistically; big graphs (svelte compiler) nearly always.
- IMPORTANT environmental note: main's node_modules had the 1.3.4 async-pool
  patch NOT applied (install predated #233) — all these measurements ran with
  the napi async pool ACTIVE (pool=4), so pool=4 does not prevent the deaths.
  Compare after reinstall: patch state must be verified with
  `grep -o '__asyncWorkPoolSize = [0-9]' node_modules/.pnpm/@rolldown+browser@1.3.4/*/dist/rolldown-binding.wasi-browser.js`.

### WebKit "The object can not be cloned" — SOLVED (PR #234)
- Reproduced exactly on production with playwright WebKit.
- The failing payload is the emnapi worker-boot message carrying the shared
  wasm memory. `WebAssembly.Memory` is not structured-cloneable in WebKit in a
  non-isolated context (it clones fine in isolated contexts in BOTH engines;
  `WebAssembly.Module` clones fine everywhere).
- bolojs.dev served `COEP: credentialless` — a Chromium-only extension WebKit
  never implemented — so only Chromium achieved cross-origin isolation.
  Fix: `require-corp` everywhere (validated zero blocked subresources across
  all catalog surfaces in both engines). WebKit then runs `node index.js`
  to completion.

## 2026-12-03 — wedge root-cause candidate: napi condvar Atomics.wait on main thread

Evidence chain, strongest to weakest:

1. Compat matrix run died with `Uncaught RuntimeError: Atomics.wait cannot be
   called in this context` thrown from `emnapi-core.js` **in the harness page**
   (vite-served, main thread). The same throw is documented in
   `shell-service.ts` (`BUNDLE_TIMEOUT_MS` comment) as leaving the napi promise
   **unsettled forever** — the exact wedge signature.
2. `@napi-rs/wasm-runtime` inconsistency: the async-work mutex lock is
   main-thread-aware (busy-spins), but the async-work condvar `wait()` calls
   `Atomics.wait` unconditionally — throws on browser main. TSFN condvar is
   guarded by its caller (returns 21); AWMT is not. Upstream bug, upstreamable.
3. Nondeterminism explained: whether the async-work scheduling path executes
   on the main-thread napi instance vs a pool worker is timing-dependent.

Fix shipped in PR #238: spin on the shared cell when on browser main instead
of `Atomics.wait` (signaler runs in a pool worker, so the spin terminates;
worst case burns CPU visibly instead of wedging silently). Patched both
installed versions: `@napi-rs/wasm-runtime` 1.2.6 and 1.2.7, all peer instances.

Validation: 12-run fastify wedge battery (fastify previously wedged
intermittently). Rates to be recorded here after the battery completes.
Note the patch cannot make things *worse* in the failure case: the pre-patch
behavior on that path was a guaranteed unsettled promise.

Also corrected: earlier sections of this doc claimed measurements ran "with
the napi async pool ACTIVE (pool=4)" — disproven later; the live path always
used the patched copy. Treat those measurements as pool-patched-state-unknown.

## 2026-12-03 (later) — wedge mechanism fully mapped; spin patch WRONG, real fix is worker-side bundling

Complete causal chain, evidence-backed:

1. `emnapi-core.full.js` `spawnThread`: pthread spawn waits for the new worker's
   readiness signal via `Atomics.wait(sab, 0, 0)` — UNBOUNDED in the `childThread`
   path (worker spawning nested worker) and in the no-timeout branch. Two failure
   modes: (a) on browser main the wait throws immediately ("cannot be called in
   this context") → unsettled promise → silent wedge; (b) inside a worker, if the
   nested worker fails to boot (opaque in cross-origin module-worker contexts per
   the 1.3.4 patch comment) the unbounded wait never returns → blocked worker →
   same silent wedge. Nondeterminism: whether spawn happens on main vs worker
   depends on pool state and timing.

2. The existing rolldown patches set `__asyncWorkPoolSize = 0` — async napi work
   then executes ON THE CALLING THREAD. When bundling runs on the page main
   thread (harness, shell-service), all AWMT machinery — including the condvar
   — runs on main. Pre-#238: condvar `Atomics.wait` throws → wedge. Post-#238
   spin patch: DEADLOCK BY CONSTRUCTION — the completion signal can only be
   produced by main-thread execution, but main is spinning and never yields.
   12-run fastify battery post-patch: ~5/5 wedged before the battery was
   stopped. The spin approach is therefore reverted/abandoned: there is NO
   correct synchronous-wait primitive on the browser main thread.

3. Correct fix direction (upstream-intended usage): run the WASI module and all
   napi execution inside a dedicated top-level module worker, never on the
   browser main thread. Atomics.wait is legal there; pool workers spawn as
   siblings rather than nested-inside-nested; the main thread only orchestrates
   via postMessage. vfs-bus is already message-passing, so the worker can bridge
   fs back to the main-thread owner. `@rolldown/browser` standalone in a plain
   Web Worker already bundles svelte/compiler correctly (proven in the upstream
   repro) — the failure is specific to bolo running it on the main thread / in
   deeply nested worker contexts.

4. Consequences: (a) the harness's in-page `bundleEntry` should move into a
   dedicated bundler worker; (b) shell-service's main-thread bundling same;
   (c) the async pool can likely be re-enabled (size >0) once execution never
   happens on main — re-evaluate the pool=0 patch afterward; (d) upstreamable
   hardening regardless: give the unbounded spawn waits timeouts so failure is
   loud rather than silent, and make AWMT/condvar behavior on browser main
   consistent (fail fast with a clear error).

5. PR #238 ships ONLY the analysis + the main-thread-detection consistency
   patch reverted — see the PR for final scope. Do not merge spin-on-main.

## 2026-12-03 (experiment in flight) — loud-timeout spawn patch: first battery inconclusive

Scratch-patched (uncommitted, directly in node_modules) the unbounded spawn
waits to 10s timed waits that throw loudly: `@emnapi/wasi-threads` 1.2.2
(dist/wasi-threads.mjs, .cjs.js, .esm-bundler.js) + `@emnapi/core`
emnapi-core.full.js (beta.2, alpha.6) and emnapi-core.js (1.11.x). Harness
restarted with cleared vite cache. First 2 runs of the fastify battery still
SILENT-wedge with zero console output — either the wedge is NOT in the spawn
handshake (mechanism refuted) or the patched code isn't what executes
(possible paths: the binding may inline its own copy, or rolldown's wasi
execution never reaches the spawn path in the wedged runs — e.g. it dies
earlier, in wasm instantiation itself). Battery continues in
/tmp/wedgetrial2.log. Next diagnostic step if it stays silent: CDP-level
target discovery to capture nested-worker console/exceptions, or instrument
the WASI instantiation path itself. Key open question: does the harness's
`import('@rolldown/browser')` serve the patched 1.3.2 copy raw via @fs or a
vite-optimized blob, and does the binding inline emnapi/wasi-threads or
import them as separate modules at runtime?

## 2026-12-03 (evening) — wedge narrowed to the hook-completion round trip: the lost-wake theory

Methodology traps that invalidated earlier measurements (do not repeat):

1. Multiple stale vite processes can serve port 5199 — `pkill -f 'vite --port'`
   kills the invoking shell mid-chain, leaving the oldest process bound to the
   port. Kill by PID, verify with curl. A stale server from BEFORE scratch
   patches invalidates every negative result.
2. vite does not log requests — `fetch()` beacons are invisible. BroadcastChannel
   beacons work from any worker to a page-side listener (proven, including blob
   workers) — pattern: `new BroadcastChannel('wedgebc').postMessage('x')` with
   `page.addInitScript` attaching a console-logging listener.
3. vite transform cache (in-memory and `.vite`) does not reliably invalidate on
   node_modules hand-edits — always restart + clear `.vite`, then verify the
   SERVED bytes contain the patch (`curl the @fs URL | grep`) before trusting
   a battery.

Established with beacon-instrumented execution (scratch patches, uncommitted):

- Wedged runs complete the entire wasm/napi boot successfully: binding evaluates,
  12MB wasm fetches, 8-12 workers eval, receive the module, instantiate
  (instantiate_ok xN), and the napi callback completes (cb_after). The
  spawn-handshake and instantiation phases are exonerated.
- pool size is irrelevant: identical wedge behavior with asyncWorkPoolSize 0
  and 4 (valid measurement this time).
- The freeze happens mid-bundling: hundreds of plugin hook calls complete
  (`hook_resolveid` x~600, `hook_load` x~250 in fastify) then activity stops at
  a nondeterministic point — the last beacons are ordinary `resolveId` calls
  for unremarkable modules (ajv/fast-uri internals).
- The hooks themselves cannot block (async wrappers around synchronous memfs
  reads). Therefore either the hook results stop being delivered back into the
  wasm, or the wasm-side scheduler parks and never resumes. Both point at the
  completion/wakeup plumbing: rolldown resolves modules in parallel across
  threads; each hook round-trips through the napi async/TSFN machinery; a lost
  wake (notify-before-wait or memory-visibility race) parks a wasm thread
  forever — consistent with every observed property: nondeterministic freeze
  point, total silence, zero CPU, memory plateau, independence of pool sizing.

Open next steps, in order:

1. Decisive upstream-attribution experiment: bundle the same fastify tree with
   @rolldown/browser in a plain harness-less page/worker (extend the /tmp/rrepro
   driver). If it wedges there too, this is an upstream emnapi/napi-rs-wasm
   race — file with the beacon evidence. If not, the difference is bolo's
   environment (cross-origin isolation, COEP/COOP, worker nesting depth) —
   bisect those.
2. Instrument the completion path itself: how a resolved hook promise wakes
   the parked wasm thread in @napi-rs/wasm-runtime (TSFN call mechanics) —
   look for the wait/notify pairing and whether notify can precede wait.
3. Consider the architectural mitigation regardless: retry-with-fresh-instance
   at the shell-service bundle layer is cheap since the wedge is detectable
   via inactivity timeout.

The scratch instrumentation lives in node_modules only — a `pnpm install`
restores pristine+patched state. Recreate with the python scripts in
/tmp/patchworker.py /tmp/patchcore2.py /tmp/patchvfs2.py (session artifacts).


## 2026-12-03 upstream-attribution experiment: upstream rolldown exonerated in all tested contexts

Decisive experiment completed with a fully harness-free reproduction (no bolo code anywhere in the page): a plain static server rewrites bare imports in the upstream `@rolldown/browser` dist files, installs the fastify tree in a real directory, and bundles the entire tree through async JavaScript plugin hooks of the same shape as bolo's vfs plugin (async `resolveId`/`load` round-trips for every module).

Results (each cell is independent page loads, 30-45s timeout):

| execution context | hook backend | result |
|---|---|---|
| top-level module worker | network fetch | 6/6 PASS — 293 module loads, 3.5-5.5s per bundle |
| page main thread | network fetch | 4/4 PASS |
| nested worker (worker-in-worker) | network fetch | 6/6 PASS — 293 loads |
| top-level worker | memory-backed immediate microtask resolution | 6/6 PASS (33 loads — see fidelity caveat) |

Zero wedges in any context. The repro used the same patched binaries bolo uses (rolldown 1.3.2 scratch copy with pool instrumentation), so the patching state is controlled for.

**Conclusion: the nondeterministic bundle wedge is specific to bolo's environment, not upstream rolldown.** Neither main-thread execution, nested-worker execution, nor immediate-microtask hook completion reproduces it. The remaining untested differences, in rough order of suspicion:

1. bolo's page environment: service worker active, multiple runtime workers alive, iframe sandboxing, higher memory pressure.
2. bolo's hook implementation details: the vfsPlugin hooks return richer result shapes and run different resolution logic.
3. repeated bundling within one page session (the harness reuses pages/containers across packages).
4. memory ceiling interactions — bolo's runtime worker holds much more live state when bundling starts.

Fidelity caveat: the memory-backed variant loaded only 33 modules — preload or resolution divergence under investigation; the network-backed variant is the high-fidelity one (293 loads, matching the harness wedge signatures).

Next lane: converge the repro toward bolo conditions one variable at a time (service worker active, bundling inside the actual bolo runtime worker, repeated rounds in one session), or bisect from the other side — strip the harness down toward the repro until wedges stop. The pragmatic mitigation track remains: retry-with-fresh-instance on wedge detection, since upstream bundling itself is proven fast and reliable.
