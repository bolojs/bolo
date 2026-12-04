# @bolojs/runtime

## 0.4.0

### Minor Changes

- [#144](https://github.com/bolojs/bolo/pull/144) [`229f749`](https://github.com/bolojs/bolo/commit/229f749ea826c124ad94b8f1e4ec19292090dc70) Thanks [@espetro](https://github.com/espetro)! - Node core-test edge fixes: `util.format` now maps Symbol to `'NaN'` under `%d`/`%i`/`%f` (instead of throwing "Cannot convert a Symbol value to a number"), renders BigInt with its `n` suffix for `%d`/`%i`, uses `parseInt` semantics for `%i`, inspects objects for `%s`, and reports `%j` cycles as `'[Circular: ~]'`. `Buffer.alloc` surfaces V8's `Invalid typed array length: N` RangeError past the 32-bit limit, `Buffer.from`'s `ERR_INVALID_ARG_TYPE` message lists `SharedArrayBuffer` like Node 22, and `Buffer.prototype.toString('utf8')` decodes through `TextDecoder` so invalid sequences consume maximal subparts (one U+FFFD) exactly like V8 — aligning the chunked `StringDecoder` output with a one-shot `Buffer.toString` for `test-string-decoder-fuzz`. `StringDecoder('utf8')` no longer strips a leading BOM, and `crypto.Hmac` gains the legacy `write`/`end`/`read` stream surface Node's `LazyTransform` exposes.

  Sync `child_process` (`spawnSync`/`execSync`/`execFileSync`) now runs for real inside process workers: the worker blocks on the sync channel while the main thread runs the child to completion through a new `child.runSync` op — sibling process workers for `node` specs (bundled file or `-e`/`-p` eval code, whose prelude now exposes `process`/`console`/`Buffer`/`require`), wasm-registry/shell dispatch for non-node commands — then ships buffered stdout/stderr/exit status back and the shim reconstructs Node's result shape (`{ pid, output, stdout, stderr, status, signal, error? }`, `ENOBUFS` on `maxBuffer` overflow, `ENOENT`-style error results). Without a backend the sync APIs keep the documented unsupported error; stdin `input` is not delivered.

  `node:net` gains an in-process `LoopbackTransport` (crossed web-stream pipes: `ECONNREFUSED` on unbound ports, `EADDRINUSE` on double-bind, peer-close EOF), now the default when no `tcpRelay`/custom transport is configured, so `net.Server.listen` + `net.connect` pair client and server sockets inside the container. `new net.Server(options?, listener?)` and `new net.Socket(options?)` now accept the Node arg shapes — a non-transport first arg shifts back to `(options, connectionListener)` instead of failing with `_transport.listen is not a function`.

  `fs` edges: `readFile`/`writeFile`/`mkdir`/`readFileSync`/`writeFileSync`/`mkdirSync` validate their path/data args synchronously (`ERR_INVALID_ARG_TYPE` before any callback or IO, like Node), `readFile*` accept open fds and return a real `Buffer` when no encoding is given (hot-layer reads go through memfs instead of the utf8-string VFS path), `writeFile` honours `flag`/`mode`, and `mkdirSync` forwards memfs' recursive-created-path return. `fs.promises.open` returns a `FileHandle` built on the `vfs.hot` fd family (`close`/`stat`/`truncate`/`chmod`/`chown`/`utimes`/`datasync`/`sync`/`read`/`readFile`/`write`/`writeFile`/`appendFile`/`Symbol.asyncDispose`), which works over a real VfsBus and the worker sync-channel facade alike.

  `process.hrtime(prev)` validates its tuple argument (`ERR_INVALID_ARG_TYPE`/`ERR_OUT_OF_RANGE`) and normalizes the diff borrow so nanoseconds stay non-negative; `process.reallyExit` throws `ProcessExit` without emitting `'exit'` handlers.

- [#89](https://github.com/bolojs/bolo/pull/89) [`91b7a70`](https://github.com/bolojs/bolo/commit/91b7a70d35358885a126c07cce468d3f99e2514f) Thanks [@espetro](https://github.com/espetro)! - Add optional `snapshot()`/`restore()` to `SandboxBackend` with a `supportsSnapshots()` type guard, plus `container.checkpoint()` / `boot({ resume })` for session-local VFS+backend checkpoints and warm starts. Backwards-compatible: `IframeSandbox` and existing backends remain valid without changes.

- [#161](https://github.com/bolojs/bolo/pull/161) [`0cc7ecb`](https://github.com/bolojs/bolo/commit/0cc7ecb65e9ac2e727956f498ec543a54568d819) Thanks [@espetro](https://github.com/espetro)! - WASM tool registry v1 ([#149](https://github.com/bolojs/bolo/issues/149)): `registerCuratedWasmTools`/`createCuratedWasmRegistry` ship curated `esbuild` and `swc` CLI tools (single-file transform over the VFS, `--version`, explicit unsupported-flag errors) loaded on demand from esm.sh with wasm binaries served through the existing OPFS-backed `loadBinary` cache. `boot()` now builds a default `createWasmRegistry()` (overridable via `BootOptions.wasmRegistry`), `ShellService` dispatches unrecognised shell commands through it before just-bash, and `NodeProcess`/process workers receive the registry so `child_process` wasm dispatch works inside spawned processes — workers re-register the curated set in their own realm.

  The default `nativeAddonLoader` (`createWasmNativeAddonLoader` + `warmWasmAddons`) resolves `.node` requires to curated WASM/JS variants — `argon2`→`argon2-wasm`, `lightningcss`→`lightningcss-wasm`, `bcrypt`→`bcryptjs` — with a `browser`-field fallback, warmed lazily the first time a bundle contains a `.node` require.

- [#129](https://github.com/bolojs/bolo/pull/129) [`4005562`](https://github.com/bolojs/bolo/commit/4005562a2bc2441429ca01429c56eb7c0a5730e7) Thanks [@espetro](https://github.com/espetro)! - Implement real `node:worker_threads`. `new Worker(filename | code, { eval, workerData, argv, env, resourceLimits })` now spawns an actual thread instead of a listener-map stub: on the container path a thread is a full process worker (worker-per-process — bundled entry + live shim registry over remote deps), reached from the main realm via `ShellService.spawnThreadProcess` and from inside a process worker via new `thread.spawn`/`thread.send`/`thread.terminate` rpc ops; standalone consumers get a browser-`Worker` bootstrap that injects `workerData` + a `parentPort` global. Full API surface: `postMessage`/`on('message')`/`'online'`/`'error'`/`'exit'`, `terminate()` → real kill (resolves exit code), `parentPort`/`workerData`/`isMainThread`/`threadId`, `MessageChannel`/`MessagePort` (native-backed where available) with `receiveMessageOnPort`, `ref`/`unref` handle tracking, `SHARE_ENV`, `setEnvironmentData`/`getEnvironmentData`, `markAsUntransferable`/`markAsUncloneable`/`isMarkedAsUntransferable`, `moveMessagePortToContext`, `postMessageToThread`, `BroadcastChannel`. The same `spawnProcess` seam wires `child_process.fork`/worker-spawn into the registry (stdout/stderr/exit + `process.send`/`process.on('message')` IPC envelopes over the THREAD_MSG transport), and threads a parent exits terminate with it. Known gaps: `resourceLimits` accepted but not enforced, `getHeapSnapshot` unsupported, MessagePort transfer only where the transport is a real postMessage boundary (not across the rpc ops channel).

### Patch Changes

- [#125](https://github.com/bolojs/bolo/pull/125) [`96021f1`](https://github.com/bolojs/bolo/commit/96021f18f76d818c3a4906966f98702e1a529160) Thanks [@espetro](https://github.com/espetro)! - Fix the matrix-wedging hangs found by the compat harness (bolojs/bolo#123):

  - `SpawnOptions.timeout` is now honoured end-to-end: `createProcess` auto-kills the spawned `NodeProcess` worker when the deadline passes, resolves `exit` with code 137, and closes the output stream — a program that never exits (ref'd handles keep its heartbeat alive, so the missed-heartbeat watchdog never fires) is reclaimed instead of hanging `exec()` forever.
  - `BrowserContainer.teardown()` now calls `ShellService.killAll()`, which terminates every spawned process worker — rebooting between packages no longer leaks workers and OOMs the renderer.
  - `bundleEntry` calls in `ShellService.runNodeApp` are wrapped in a 30s watchdog; on expiry the new `resetBundler()` export drops the cached rolldown/oxc module handles so the next call re-initialises instead of reusing a WASM instance poisoned by a sporadic `Atomics.wait cannot be called in this context` throw (which left the promise unsettled forever).
  - Bounded handshakes: `SWSandbox`'s INIT_PORT → PORT_READY wait times out after 15s, and `IframeSandbox.init`'s `sandbox-ready`/`ready` waits after 10s, so a stuck boot fails fast instead of burning the package budget.
  - `PackageManager` tarball fetches and registry packument fetches now carry a 30s `AbortSignal.timeout`, so a stalled registry cannot hang `install()`.

- [#176](https://github.com/bolojs/bolo/pull/176) [`300dad2`](https://github.com/bolojs/bolo/commit/300dad226c50a776b20cbfae1e7953242866825f) Thanks [@espetro](https://github.com/espetro)! - New package `@bolojs/next-server`: `NextDevServer`, a browser-native Next.js Pages Router dev server modeled on `@bolojs/vite-server`. Filesystem routes with dynamic segments and catch-alls, `_app` bootstrap, document shell assembly, API routes through `onFetch`, `getStaticProps` at request time, full-reload HMR over BroadcastChannel, built-in `next/*` shims (head, link, router, dynamic, image, script), oxc-transform page transforms, and a `nextTemplate` create-next-app Pages tree export. The `@bolojs/runtime` `RuntimeBuilder` mounts it at `/__next/` next to the vite preview at `/__preview/`.

  Known limitation: `@next/swc-wasm-web` was evaluated and rejected; its wasm build hardwires Next's client-bundle page transform (strips `getStaticProps`), so transforms are oxc-only for now.

- [#114](https://github.com/bolojs/bolo/pull/114) [`5d18830`](https://github.com/bolojs/bolo/commit/5d188305c1db0f649e54429cde3202ba9c8fc96b) Thanks [@espetro](https://github.com/espetro)! - Broaden `fs` shim surface via memfs (`vfs.hot`/`vfs.vol` passthrough): `realpath*` incl. `.native`, fd API + `fs.promises.open` FileHandle, `rename`/`unlink`/`copyFile`/`appendFile`/`access`/`mkdtemp`/`rmdir`/`truncate`/`chmod`/`utimes`/`cp`/`statfs`, `createReadStream`/`createWriteStream`, `watchFile`/`unwatchFile`, `constants`, stream/stat classes, Node-style callbacks on the async API, and `fs.promises` parity. Expand `process` surface: `env` Proxy with ToString coercion, `arch`/`execPath`/`release`/`features`/`config`, `emitWarning`, `setUncaughtExceptionCaptureCallback`/`hasUncaughtExceptionCaptureCallback` (wired into the process worker's uncaught path), and `getBuiltinModule` resolving through the live registry. Complete `child_process` export shape (`execFile`, `execFileSync`, `ChildProcess`, `spawnfile`/`spawnargs`/`stdio`/`signalCode`, `ref`/`unref`) for globby/del-style imports. Fix timers singleton leak: each live registry now gets its own timers object so the process worker's `Object.assign` no longer mutates the shared unenv module across coexisting containers.

- [#119](https://github.com/bolojs/bolo/pull/119) [`12bcca5`](https://github.com/bolojs/bolo/commit/12bcca56b7a2752e65acb486c242c6065d50e0de) Thanks [@espetro](https://github.com/espetro)! - Fix process workers crashing at fs-shim construction (`TypeError: Cannot read properties of undefined (reading 'native')`). The fs breadth surface added in the fs-shim expansion assumed `vfs.hot` was a real memfs `IFs`; inside process workers it is an RPC facade, so `hot.realpath.native`, `hot.promises`, `vfs.vol` and `hot.constants` were absent. The worker facade now proxies the full memfs surface the shim touches — `vfs.hot.*` sync ops (incl. the fd family with buffer round-trips), `vfs.hot.<m>` callback methods over async RPC, `vfs.hot.promises.<m>`, `vfs.hot.realpathNative`/`vfs.hot.realpathSyncNative`, `vfs.hot.constants` and `vfs.vol.cpSync`/`vfs.vol.statfsSync` — with the method lists shared between `remote-ops.ts` (main) and `remote-objects.ts` (worker) via `remote-vfs-surface.ts` so the two sides cannot drift again. The fs shim feature-detects the breadth surface at construction: absent members (live objects that cannot cross the boundary — FileHandle, Dir, streams, stat watchers) fail with a clear "not supported by this VFS backend" error at call time instead of a TypeError at construction. The shared RPC marshaller now encodes `undefined` explicitly so optional args no longer arrive as `null` over the sync channel.

- Updated dependencies [[`422d0a6`](https://github.com/bolojs/bolo/commit/422d0a6e579f6678108893137cb343da65ae5ed3), [`cf40f67`](https://github.com/bolojs/bolo/commit/cf40f676735a3f012f4bc697c192d68c222fa9a3), [`b6bb9ed`](https://github.com/bolojs/bolo/commit/b6bb9ed4ff0f94099de5ec587d4511e33d21e799), [`05f331e`](https://github.com/bolojs/bolo/commit/05f331e673022e2b4bcc16c479b237c2b48646ae), [`191db09`](https://github.com/bolojs/bolo/commit/191db096ac05effe6a4e0435181b9aeee037d3ad), [`96021f1`](https://github.com/bolojs/bolo/commit/96021f18f76d818c3a4906966f98702e1a529160), [`5dc1685`](https://github.com/bolojs/bolo/commit/5dc168521945f50d7b07d9f305a84b69a7871909), [`300dad2`](https://github.com/bolojs/bolo/commit/300dad226c50a776b20cbfae1e7953242866825f), [`229f749`](https://github.com/bolojs/bolo/commit/229f749ea826c124ad94b8f1e4ec19292090dc70), [`5d18830`](https://github.com/bolojs/bolo/commit/5d188305c1db0f649e54429cde3202ba9c8fc96b), [`587d758`](https://github.com/bolojs/bolo/commit/587d75858239f9bdc1a201b9fff9d998ff979399), [`7f0ec39`](https://github.com/bolojs/bolo/commit/7f0ec39cdd21029dc79132304a4d5bcbb3437923), [`448bbf8`](https://github.com/bolojs/bolo/commit/448bbf8098d7bdedc16d1a0fee79e16cf821db08), [`0cc7ecb`](https://github.com/bolojs/bolo/commit/0cc7ecb65e9ac2e727956f498ec543a54568d819), [`52737a2`](https://github.com/bolojs/bolo/commit/52737a2d733fa55f237c69bf97466994c57f37df), [`4005562`](https://github.com/bolojs/bolo/commit/4005562a2bc2441429ca01429c56eb7c0a5730e7), [`12bcca5`](https://github.com/bolojs/bolo/commit/12bcca56b7a2752e65acb486c242c6065d50e0de)]:
  - @bolojs/registry@0.4.0
  - @bolojs/node-web-shims@0.4.0
  - @bolojs/node-runtime-shims@0.4.0
  - @bolojs/sandbox@0.3.1
  - @bolojs/pm@0.4.0
  - @bolojs/next-server@0.2.0
  - @bolojs/vite-server@0.3.1

## 0.3.0

### Minor Changes

- [#81](https://github.com/bolojs/bolo/pull/81) [`397f780`](https://github.com/bolojs/bolo/commit/397f780cad0348a5564d46f706045256bda93c17) Thanks [@espetro](https://github.com/espetro)! - Initial public release.

- [#81](https://github.com/bolojs/bolo/pull/81) [`f444253`](https://github.com/bolojs/bolo/commit/f44425329d9f7c1dc7025effb3a2e88dd74b0a62) Thanks [@espetro](https://github.com/espetro)! - Process model: every Node process now runs in its own Worker.

  - Worker-per-process spine with remote dependency loading and a synchronous worker-main channel (SharedArrayBuffer plus sync XHR through the service worker).
  - Real `kill()`: terminating a process tears down its worker and handles.
  - Faithful exit codes: `process.exit()` is uncatchable, uncaught crashes run `exit` handlers and report a non-zero code, and output is gated after exit.
  - Event-loop liveness: handle-tracked timers and servers keep a process alive until idle, with `process.nextTick` queue and macrotask `setImmediate` semantics matching Node.

### Patch Changes

- Updated dependencies [[`397f780`](https://github.com/bolojs/bolo/commit/397f780cad0348a5564d46f706045256bda93c17), [`f444253`](https://github.com/bolojs/bolo/commit/f44425329d9f7c1dc7025effb3a2e88dd74b0a62)]:
  - @bolojs/fs@0.3.0
  - @bolojs/log@0.3.0
  - @bolojs/node-runtime-shims@0.3.0
  - @bolojs/node-web-shims@0.3.0
  - @bolojs/pm@0.3.0
  - @bolojs/registry@0.3.0
  - @bolojs/sandbox@0.3.0
  - @bolojs/vite-server@0.3.0

## 0.2.0-rc.0

### Minor Changes

- [#81](https://github.com/bolojs/bolo/pull/81) [`397f780`](https://github.com/bolojs/bolo/commit/397f780cad0348a5564d46f706045256bda93c17) Thanks [@espetro](https://github.com/espetro)! - Initial public release.

- [#81](https://github.com/bolojs/bolo/pull/81) [`f444253`](https://github.com/bolojs/bolo/commit/f44425329d9f7c1dc7025effb3a2e88dd74b0a62) Thanks [@espetro](https://github.com/espetro)! - Process model: every Node process now runs in its own Worker.

  - Worker-per-process spine with remote dependency loading and a synchronous worker-main channel (SharedArrayBuffer plus sync XHR through the service worker).
  - Real `kill()`: terminating a process tears down its worker and handles.
  - Faithful exit codes: `process.exit()` is uncatchable, uncaught crashes run `exit` handlers and report a non-zero code, and output is gated after exit.
  - Event-loop liveness: handle-tracked timers and servers keep a process alive until idle, with `process.nextTick` queue and macrotask `setImmediate` semantics matching Node.

### Patch Changes

- Updated dependencies [[`397f780`](https://github.com/bolojs/bolo/commit/397f780cad0348a5564d46f706045256bda93c17), [`f444253`](https://github.com/bolojs/bolo/commit/f44425329d9f7c1dc7025effb3a2e88dd74b0a62)]:
  - @bolojs/fs@0.2.0-rc.0
  - @bolojs/log@0.2.0-rc.0
  - @bolojs/node-runtime-shims@0.2.0-rc.0
  - @bolojs/node-web-shims@0.2.0-rc.0
  - @bolojs/pm@0.2.0-rc.0
  - @bolojs/registry@0.2.0-rc.0
  - @bolojs/sandbox@0.2.0-rc.0
  - @bolojs/vite-server@0.2.0-rc.0
