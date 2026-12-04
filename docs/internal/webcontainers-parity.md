# WebContainers feature-parity assessment (2026-12-03)

Lane requested by Quim: compare bolo against webcontainers.io's advertised
surface. Status legend: ✅ parity measured · 🟡 partial / in flight · ❌ gap · ⬜ unmeasured

## 1. Native package managers — 🟡

WebContainers: "run native package managers" (npm/pnpm/yarn in-browser),
claims "up to 10x faster than local" on install.

bolo: the `packages/npm` installer is a browser-native resolver+tarball
extractor (registry resolve → vfs). Since the first version of this doc it
gained lifecycle scripts (preinstall/install/postinstall in dependency
order — packages/npm/src/lifecycle.ts), lockfile write + replay
(lockfile-writer.ts/lockfile-replay.ts), and a virtual store. Still
missing: shell aliases (`npm install` as a command), workspaces, bin
linking. Peer-dep auto-install landed in #265 (npm v7+ semantics).

Measured install performance (2026-12-03, single run directional):
bolo's installer cold-installs at-or-below native npm cold wall-clock —
ratios 0.66–0.91x across tiny (is-odd), small (lodash-es), medium
(react+react-dom) sets — and warm re-install is ~1ms vs npm's 250–440ms.
Registry response cache + in-memory vfs extraction beats npm's
disk-backed node_modules materialization. The "up to 10x faster than
local" direction is validated for warm paths; cold is faster but not
10x. TODO: pnpm/bun baselines, larger trees, memory under load.

Gap list by priority: (a) `npm`/`pnpm`/`bun` shell aliases routing to the
installer; (b) lockfile read/write; (c) lifecycle scripts — many packages
need them (esbuild-class); (d) workspaces.

## 2. Full browser support — 🟡

WebContainers: Chromium-only in practice (requires cross-origin isolation
+ SharedArrayBuffer; they document Chrome/Edge, Firefox flagged as
unsupported for years).

bolo measured: Chrome tier-1 ✅; WebKit — the COEP `credentialless` bug
(#234) was the blocker, now `require-corp`; demo verified end-to-end in
playwright WebKit (node index.js → exit 0). Firefox 151 measured
2026-12-03: harness page loads AND the container boots ✅ — already
beyond webcontainers, which is Chromium-only. Exec verification blocked
by playwright-firefox juggler transport instability (FFSession assertion
crash in the driver, not a bolo failure) — needs driver-version alignment
or a non-playwright drive method. Safari TP: ⬜ unmeasured. Servo recipe: ⬜ not started — needs
SharedArrayBuffer + module workers + BroadcastChannel (all in-progress
upstream).

TODO: cross-engine regression matrix in CI (playwright already abstracts
engines; the compat matrix harness is Chromium-only today).

## 3. All major frameworks — 🟡

Measured in-container (matrix probes, 2026-12-04): react 3/3, vue 3/3,
svelte 2/2 (compiler passes post-UMD fix #284), preact 2/2, solid-js 2/2,
lit 2/2, @angular/core 3/3, @builder.io/qwik 2/2 — eight frameworks PASS.
astro fails at install/bundle with Array buffer allocation failed — the
large-tree resource-ceiling class, not a compat gap. next.js 🟡 (Pages
Router emulation in next-server, not App Router), nuxt ⬜, remix ⬜.
WebContainers claims "all major frameworks" — their mean is dev servers
run unmodified; bolo's is framework-adapter based (vite-server/next-server
packages), so probe-level compat understates dev-server parity.

## 4. Run WASM out of the box — ✅ measured

Probe measured 2026-12-03 in-container: `WebAssembly` global present,
sync validate, async compile, instantiate, execute (hand-assembled module
returns correct results) — dynamically built wasm binaries load and run.
`compileStreaming` present. napi-wasi chains additionally proven: rolldown
bundles, lightningcss transforms, @rspack/browser imports+memfs (compile
blocked on the emnapi thread-handle collision — see census).

## 5. Audit system, import/export, registry-loaded environments — ❌ gap

WebContainers doesn't really have this either in the docker sense, but
bolo has nothing: no environment snapshot export format, no "load project
from registry/URL" beyond npm installs, no audit log of container actions.

Closest existing piece: the vfs packed-binary snapshot streaming built for
the off-thread bundling worker (#249) — a serialization format already
exists and could be the seed of an export/import format. TODO lane:
(a) vfs snapshot → downloadable archive (tar/zip); (b) boot container
from such an archive or a registry-hosted template (docker-hub analogy:
template registry keyed by framework/use-case); (c) audit hook surface
on vfs-bus observable events.

## Scoreboard vs webcontainers claims

| capability | webcontainers | bolo today |
|---|---|---|
| in-browser Node runtime | ✅ | ✅ |
| npm/pnpm/yarn native | ✅ | 🟡 installer yes, CLI aliasing no |
| chromium support | ✅ | ✅ |
| firefox/safari | ❌/🟡 | 🟡 webkit yes, firefox unmeasured |
| major frameworks | ✅ | 🟡 react/vue/svelte + next pages |
| websockets in-container | ✅ virtualized stack | ✅ cross-realm bridge (#273) |
| wasm out-of-box | ✅ | ✅ incl. dynamic compilation |
| env export/import | 🟡 proprietary | ❌ not started |
