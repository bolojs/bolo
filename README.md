<p align="center">
  <img src="assets/brand/logo.png" alt="bolo" width="120" height="120" />
</p>

# bolo: run Node.js in the browser

Run npm packages, scripts, and dev servers in a browser tab, without a server or an account. bolo is an open-source (Apache 2.0) JavaScript runtime and an alternative to WebContainers.

**Developer Preview.** [Website](https://bolojs.dev) · [Try the sandbox](https://bolojs.dev/sandbox/) · [Docs](https://bolojs.dev/docs/) · [Compatibility](https://bolojs.dev/compat/) · [Docs for agents](https://bolojs.dev/llms.txt)

![A Node.js HTTP server running in a browser tab](apps/site/landing/public/og.png)

## Use it in your app

```bash
npm i @bolojs/runtime
```

```ts
import { boot } from "@bolojs/runtime";

const container = await boot({ workdirName: "/home/web" });
await container.mount({ "hello.js": { file: { contents: `console.log("hello from bolo")` } } });

const proc = container.spawn("node", ["hello.js"]);
proc.output.pipeTo(new WritableStream({ write: (chunk) => console.log(chunk) }));
await proc.exit;
```

Your page must be cross-origin isolated (COOP, COEP and CORP headers). See [Getting Started](https://bolojs.dev/docs/getting-started/).

## What you can build with it

- Interactive docs, tutorials and playgrounds that execute real Node.js code.
- A place for AI agents to run code in the user's browser instead of on your servers.
- In-browser IDEs with a file tree, terminal and live preview.

## How it compares

Each runtime is checked side by side on the [compatibility page](https://bolojs.dev/compat/); the trade-offs are written up in [Alternatives](https://bolojs.dev/docs/alternatives/).

## Develop

```bash
git clone https://github.com/bolojs/bolo
cd bolo
pnpm install && pnpm build
pnpm --filter @bolojs/example-app-builder dev
```

## Packages

| Package | What it does |
|---|---|
| [`@bolojs/runtime`](packages/runtime) | Core container API, `boot()` |
| [`@bolojs/fs`](packages/vfs-bus) | Virtual filesystem (memfs + OPFS) |
| [`@bolojs/pm`](packages/npm) | Browser-native npm installer |
| [`@bolojs/registry`](packages/wasm-registry) | In-browser bundler (rolldown + oxc-transform) |
| [`@bolojs/sandbox`](packages/sw-sandbox) | ServiceWorker network proxy |
| [`@bolojs/node-web-shims`](packages/node-web-shims) | `node:*` to Web API shims |
| [`@bolojs/node-runtime-shims`](packages/node-runtime-shims) | `node:*` to VFS/sandbox bridges |
| [`@bolojs/vite-server`](packages/vite-server) | Vite dev server inside a container |
| [`@bolojs/vite-preset`](packages/vite-preset) | Vite preset for apps embedding bolo |
| [`@bolojs/next-server`](packages/next-server) | Next.js dev server inside a container |
| [`@bolojs/lockfile`](packages/lockfile) | npm, yarn, pnpm and bun lockfile parser |
| [`@bolojs/log`](packages/log) | Internal diagnostics |

The QuickJS agent sandbox has moved to its own repo: [bolojs/quickjs-sandbox](https://github.com/bolojs/quickjs-sandbox).

## License

Apache 2.0
