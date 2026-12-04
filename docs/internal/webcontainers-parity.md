# WebContainers feature-parity assessment (2026-12-03)

Lane requested by Quim: compare bolo against webcontainers.io's advertised
surface. Status legend: ✅ parity measured · 🟡 partial / in flight · ❌ gap · ⬜ unmeasured

## 1. Native package managers — 🟡

WebContainers: "run native package managers" (npm/pnpm/yarn in-browser),
claims "up to 10x faster than local" on install.

bolo: the `packages/npm` installer is a browser-native resolver+tarball
extractor (registry resolve → vfs). It is NOT npm-the-program — there are
no aliases (`npm install` as a shell command doesn't exist yet), no lockfile
semantics, no lifecycle scripts (pre/postinstall), no workspaces, no bin
linking. Peer-dep auto-install landed in #265 (npm v7+ semantics).

Measured install performance: not yet benchmarked as its own lane — the
bench harness (#267) measures compute/fs/cold-exec but not install
throughput. TODO: install-benchmark lane (cold/warm cache, package count
scaling, memory under load) against Node-local npm/pnpm/bun baselines.

Gap list by priority: (a) `npm`/`pnpm`/`bun` shell aliases routing to the
installer; (b) lockfile read/write; (c) lifecycle scripts — many packages
need them (esbuild-class); (d) workspaces.

## 2. Full browser support — 🟡

WebContainers: Chromium-only in practice (requires cross-origin isolation
+ SharedArrayBuffer; they document Chrome/Edge, Firefox flagged as
unsupported for years).

bolo measured: Chrome tier-1 ✅; WebKit — the COEP `credentialless` bug
(#234) was the blocker, now `require-corp`; demo verified end-to-end in
playwright WebKit (node index.js → exit 0). Firefox: ⬜ unmeasured —
requires cross-origin isolation, which Firefox supports since v79+;
expectation is it works but SW+COOP/COEP headers need verification.
Safari TP: ⬜ unmeasured. Servo recipe: ⬜ not started — needs
SharedArrayBuffer + module workers + BroadcastChannel (all in-progress
upstream).

TODO: cross-engine regression matrix in CI (playwright already abstracts
engines; the compat matrix harness is Chromium-only today).

## 3. All major frameworks — 🟡

Measured in-container: react ✅ vue ✅ svelte ✅ (vite lanes), angular ⬜,
solid ⬜, qwik ⬜, next.js 🟡 (Pages Router emulation in next-server, not
App Router), nuxt ⬜, astro ⬜, remix ⬜. WebContainers claims "all major
frameworks" — their mean is dev servers run unmodified; bolo's is
framework-adapter based (vite-server/next-server packages).

TODO: extend matrix with solid/qwik/astro probes — pure-JS framework
packages should pass cheaply since the interop fixes.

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
