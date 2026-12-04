# @bolojs/next-server

## 0.2.0

### Minor Changes

- [#176](https://github.com/bolojs/bolo/pull/176) [`300dad2`](https://github.com/bolojs/bolo/commit/300dad226c50a776b20cbfae1e7953242866825f) Thanks [@espetro](https://github.com/espetro)! - New package `@bolojs/next-server`: `NextDevServer`, a browser-native Next.js Pages Router dev server modeled on `@bolojs/vite-server`. Filesystem routes with dynamic segments and catch-alls, `_app` bootstrap, document shell assembly, API routes through `onFetch`, `getStaticProps` at request time, full-reload HMR over BroadcastChannel, built-in `next/*` shims (head, link, router, dynamic, image, script), oxc-transform page transforms, and a `nextTemplate` create-next-app Pages tree export. The `@bolojs/runtime` `RuntimeBuilder` mounts it at `/__next/` next to the vite preview at `/__preview/`.

  Known limitation: `@next/swc-wasm-web` was evaluated and rejected; its wasm build hardwires Next's client-bundle page transform (strips `getStaticProps`), so transforms are oxc-only for now.

### Patch Changes

- Updated dependencies [[`422d0a6`](https://github.com/bolojs/bolo/commit/422d0a6e579f6678108893137cb343da65ae5ed3), [`191db09`](https://github.com/bolojs/bolo/commit/191db096ac05effe6a4e0435181b9aeee037d3ad), [`96021f1`](https://github.com/bolojs/bolo/commit/96021f18f76d818c3a4906966f98702e1a529160), [`587d758`](https://github.com/bolojs/bolo/commit/587d75858239f9bdc1a201b9fff9d998ff979399), [`448bbf8`](https://github.com/bolojs/bolo/commit/448bbf8098d7bdedc16d1a0fee79e16cf821db08), [`0cc7ecb`](https://github.com/bolojs/bolo/commit/0cc7ecb65e9ac2e727956f498ec543a54568d819)]:
  - @bolojs/registry@0.4.0
