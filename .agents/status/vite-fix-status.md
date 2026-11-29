# vite probe fix — status

Branch: fix/vite-probe-rolldown

## Result
VITE PROBE PASSES (2 consecutive runs: 37.6s, 25.0s). The probe imports
`vite` (8.4.0 installed by the harness) and asserts `typeof vite.createServer === 'function'`.

## What shipped
1. `packages/wasm-registry/src/bundle.ts`
   - `__rolldownBrowserUrl` global seam + `rolldownBrowserAliasPlugin`
     (registered before vfsPlugin) rewrites bare `rolldown` + subpaths to the
     host-served same-origin `@rolldown/browser` dist URL as EXTERNAL imports.
   - `import.meta.url` in VFS modules is bound to a synthetic `file://` URL of
     the module's VFS path (quote/key-aware rewrite) so package-dir probes and
     `createRequire(import.meta.url)` see a well-formed absolute path instead
     of the bundle's blob: URL.
2. `apps/compat-harness/vite.config.ts` + `src/main.ts`
   - Publishes `__rolldownBrowserUrl = origin + /@fs/<abs dist>` (resolved from
     wasm-registry's scope at config load).
   - `server.fs.allow` includes the workspace root + the pnpm-store dist dir.
   - `browserChainRewrite` transform: `shared/parse-BOsKGaik.mjs` →
     `rolldown-binding.wasi-browser.js` (the parseAst chain otherwise imports
     the native CJS binding); `utils-index.browser.mjs` node:fs/node:events →
     stub + shim.
   - `src/rolldown-node-fs-stub.mjs`: throwing stubs for fs sync helpers the
     browser build imports at module scope (watcher-only, never run).
3. `packages/node-runtime-shims/src/module-shim.ts`
   - `createRequire` accepts `file://` URLs (the bundler now emits them).
   - Bare npm `require()` resolves from the VFS node_modules tree (ancestor
     walk, main/index fallback) and compiles the CJS entry — vite's runtime
     `require("picomatch")` now works.

## Verify loop
- `flock /tmp/tsc.lock pnpm build` (registry, runtime-shims, harness) green.
- Harness dev server: `npx vite --port 5199 --strictPort` (tmux session vitefix).
- `node bin/cli.js --url http://localhost:5199 --packages "vite" --output /tmp/x.json`
  → status pass.

## Regression sweep (closeout, 2026-11-29)
Full matrix after rebuild + resume: **100 pass / 7 fail / 4 skip of 111 npm**
(baseline: 99 pass of 111 — net +1, vite newly passing). Vite passes
(17.9s in-matrix + isolated reruns). Canaries: all 8 `failedAsExpected` green.
Remaining fails are all pre-existing, none caused by this branch:
- webpack / jest / linkedom / dompurify: `bundleEntry timed out` wedges.
  dompurify passes on isolated rerun (wedge-cascade flake from the jest wedge
  earlier in the same page session), so the durable wedge set is
  webpack/jest/linkedom — unchanged from before the branch.
- yup (property-expr MISSING_EXPORT `getter`), semver (undefined
  `module.exports` in CJS ns), sucrase (bundle warning fail) — pre-existing.
- express passed this run (6817ms) — the earlier 60s page-hang in the killed
  session's partial did not reproduce after resume.
- skips: parcel, rspack, turbo, ws (unchanged, unsupported).

## Out of scope (ledgered, not fixed)
- Bundle warnings for esbuild/yaml/jiti/tsx/@vitejs/devtools — optional deps
  vite requires lazily; the probe passes without them. Fixing the require-time
  MODULE_NOT_FOUND for those is separate work.
- `optimizeDeps.esbuildOptions` deprecation warning in vite 8 (pre-existing).
- `inlineDynamicImports` deprecation warning from rolldown (pre-existing).
