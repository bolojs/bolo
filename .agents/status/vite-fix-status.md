# vite probe fix — status

Branch: fix/vite-probe-rolldown

## Plan
Alias bare `rolldown` (+ subpaths) to a same-origin `@rolldown/browser` URL at
bundle time via a new alias plugin in packages/wasm-registry/src/bundle.ts,
driven by a globalThis.__rolldownBrowserUrl seam set by the host page.
apps/compat-harness publishes the URL.

## Subpath mapping (vite 8.1.5 imports: rolldown, /utils, /plugins, /parseAst, /experimental, /filter)
- rolldown -> dist/index.browser.mjs
- rolldown/utils -> dist/utils-index.browser.mjs
- rolldown/plugins -> dist/plugins-index.browser.mjs
- rolldown/parseAst -> dist/parse-ast-index.mjs
- rolldown/experimental -> dist/experimental-index.browser.mjs
- rolldown/filter -> dist/filter-index.mjs

## Done
- Design confirmed; vite import surface verified.

## In progress
- bundle.ts alias plugin + compat-harness wiring.

## Out of scope (ledger)
- Follow-on vite probe failures after the rolldown fix: esbuild/yaml/jiti/tsx
  MODULE_NOT_FOUND inside the container — separate resolution work.
