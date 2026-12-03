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
