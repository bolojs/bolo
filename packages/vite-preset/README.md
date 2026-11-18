# @bolojs/vite-preset

Vite preset for apps embedding [bolo](https://github.com/bolojs/bolo). Wires `node:*` polyfills via `@bolojs/node-web-shims` so your app's own build resolves the same Node built-ins bolo needs, and ships the two things a deployed bolo app must serve itself: the cross-origin-isolation headers and the sandbox service worker.

## Install

```bash
npm i -D @bolojs/vite-preset
```

## Usage

```ts
// vite.config.ts
import { defineConfig, mergeConfig } from "vite";
import { bolojsPreset } from "@bolojs/vite-preset";

export default defineConfig((env) => mergeConfig(bolojsPreset(), {
  // your app's own vite config
}));
```

## What the preset does

### Cross-origin isolation (dev and production)

`bolojsPreset()` sets `server.headers` and `preview.headers` to the same header set it emits for production (`hostHeaders`): `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless`, and `Cross-Origin-Resource-Policy: same-origin`. Dev, preview, and a deployed host therefore agree on what "cross-origin isolated" means; `self.crossOriginIsolated` is true in all three.

The only known difference from a deployed host: Vite's dev server applies headers per-response from config, so they cover everything the dev server itself serves. A static host applies the emitted `_headers` file to every response including assets the preset never sees; both cover the full surface bolo needs (document, worker scripts, WASM binaries).

### Service worker (`sw.js`)

A deployed bolo app needs `sw.js` at the app root so the ServiceWorker-based sandbox (`@bolojs/sandbox`, `SWSandbox.create({ swPath: "/sw.js" })`) can register and intercept the virtual origin. Without it the runtime's default `swPath` 404s into the host's HTML fallback, the browser rejects the script MIME type, and containers run with no sandbox.

The preset serves `/sw.js` from memory on the dev server (unless you already have `public/sw.js`, which then wins) and emits it into `build` output. The script is generated once, in `@bolojs/sandbox`, from `packages/sw-sandbox/src/sw.ts`; the preset only copies that artifact.

### `_headers` for static hosts

At build time the preset emits a `_headers` file (Cloudflare Pages / Netlify format) applying the header set above to `/*`. Cloudflare Pages and Netlify read this file automatically; for other hosts, translate the block into the host's header config. The values come from the exported `hostHeaders` constant, so dev and production cannot drift:

```ts
import { hostHeaders, hostHeadersFile } from "@bolojs/vite-preset";
```

### Opt-out

If your host configures headers out-of-band, or you already ship your own `sw.js`, disable parts of the plugin:

```ts
mergeConfig(bolojsPreset(), {
  plugins: [],
});
```

or pass options to `bolojsHostConfigPlugin({ serviceWorker: false, headersFile: false, headers, swPath })` and spread `bolojsPreset()`'s remaining config yourself (the preset adds the plugin with defaults; merge `plugins` manually to override).

## Docs

https://bolojs.dev/docs/getting-started/

## License

Apache-2.0
