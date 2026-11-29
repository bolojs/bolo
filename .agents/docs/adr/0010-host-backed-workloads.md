# ADR-0010: Host-backed workloads

## Status

Proposed, 2026-11-18. Nothing is implemented by this ADR; it records a seam and the evidence behind it.

## Context

bolo runs Node.js workloads in the browser. That covers a large fraction of the npm ecosystem, but not all of it. Three classes of workload cannot execute in a browser at all:

1. **Native `.node` addons.** A package that ships a compiled N-API binding and no WASM or browser build cannot be loaded in the browser, because there is no ABI to dlopen against and no syscall surface to back it.
2. **Real TCP servers.** `node:net` in the browser can only reach a loopback server that lives in the same realm. Listening on a real port, or connecting to a real remote host, needs a socket the browser does not have.
3. **Heavy native binaries.** `turbo` is a wrapper around a native Rust binary; `rspack`'s core requires `@rspack/binding-*`; `parcel` needs `@parcel/rust`. These are platform binaries, not JavaScript, and no WASM build of them is published.

The compat matrix records exactly this. `apps/site/landing/public/results/package-matrix.json` currently shows `parcel` (`package-matrix.json:111`), `rspack` (`package-matrix.json:795`), and `turbo` (`package-matrix.json:807`) as `status: "skip"` with `expectation.lane: "C"`. `apps/compat-harness/src/package-runner.ts:11` defines lane C as "unsupported native lane; no browser/WASM story exists", and `apps/compat-harness/src/expected-fail.ts:28` treats lane C as platform-bound, excluded from the fixable-failure score. The per-package reasons are in `apps/compat-harness/src/package-expectations.json`: parcel is a napi-rs binding whose `parcel_node_bindings.wasm` is never published to npm (`package-expectations.json:24`), rspack's core needs a native Rust binding (`package-expectations.json:29`), and turbo has no browser-compatible build at all (`package-expectations.json:34`).

Note the contrast with lane A. `esbuild` (`package-matrix.json:55`) is also a native binary, but `esbuild-wasm` exists and is registered as a curated WASM tool, so it passes. The difference is not "native versus not native", it is "does a WASM or pure-JS equivalent exist". Where one does not, the only remaining option is to run the workload somewhere other than the browser.

The interesting question is not whether a host can run these workloads (a real Node process obviously can), but whether bolo's architecture has a place to put that capability. The argument for putting it there, rather than telling users to leave the browser, is that a host-backed workload still needs a filesystem, a process, and a stdio channel. The user is inside a bolo container. Moving the whole workload to a separate machine means the container's VFS, its installed `node_modules`, and its build artifacts are no longer the ones being executed. If the host transport is designed to run against the container's own VFS, the seam is worth building.

### The seams that already exist

bolo is not starting from zero here. The architecture already has three injectable boundaries that a host-backed workload could plug into, plus one registry that already models "a tool that lives somewhere and answers with a result".

**The sandbox tier.** `packages/runtime/src/sandbox-backend.ts:13` defines `SandboxBackend` with `run(code): Promise<SandboxRunResult>` and `dispose()`, plus optional `snapshot`/`restore`. It is injected per container via `BootOptions.sandbox` (`packages/runtime/src/container-types.ts:22`), and `packages/runtime/src/container-types.ts:21` documents the default as `IframeSandbox`. This is the seam for "code that runs somewhere other than the page's own realm", and it already has a second implementation outside this repo (QuickJSSandbox, `packages/runtime/src/sandbox-backend.ts` is the interface it implements).

**The capability backends.** `packages/node-runtime-shims/src/live.ts:183` defines `LiveShimRegistryOptions`, and `live.ts:212-216` exposes four injectable backends: `netBackend`, `dgramBackend`, `tlsBackend`, `workerThreadsBackend`, plus `nativeAddonLoader` at `live.ts:216`. These are resolved through a declarative candidate list. `packages/node-runtime-shims/src/backend-registry.ts:45` implements `resolveBackend`, which takes an ordered candidate list and returns the first present candidate together with its diagnostic name ("tcp-relay", "loopback", "host-net", "host-dgram", "host-tls"). `backend-registry.ts:22` provides `registration(name, create, protocols)` so a host can register a backend lazily, with the factory invoked only if that candidate wins. The concrete resolution sites are `live.ts:349` (dgram: host backend, then in-realm loopback), `live.ts:366` (tls: host backend only, otherwise the honest skeleton throws `ERR_BOL_UNSUPPORTED_TLS_BACKEND`), `live.ts:387` (net: host backend, then `tcp-relay`-derived transport, then in-realm `LoopbackTransport`), and `live.ts:373` (worker_threads: host backend replaces the shim outright).

**The WASM tool registry.** `packages/wasm-registry/src/registry.ts:18` defines `registerWasmTool(name, loader)`. The registry is a name to loader map (`registry.ts:13`) with a promise cache on first resolve (`registry.ts:16`, `registry.ts:22`). A `WasmTool` (`registry.ts:7`) is exactly the shape a host-backed workload would have: `run(args, stdin) -> { stdout, stderr, exitCode }` (`registry.ts:1`). The curated tools register through it (`packages/wasm-registry/src/curated-tools.ts:576` registers `esbuild`, `curated-tools.ts:577` registers `swc`), and the container dispatches commands to it via `createWasmRegistry().dispatch` (`registry.ts:40`). A host-backed `parcel` or `turbo` would register here and would be dispatched by exactly the same command routing, with no new dispatch path.

**The native-addon variant table.** `packages/wasm-registry/src/native-addon-resolver.ts:13` defines `NATIVE_ADDON_WASM_VARIANTS`, a curated map from a package that ships a native binding to the WASM or pure-JS package that replaces it. Its resolution order is documented at `native-addon-resolver.ts:160-164`: owning package name to variant table, then the package's `browser` field remap, then a catalogued `ERR_BOL_UNSUPPORTED_NATIVE_ADDON` naming the variant that would have satisfied the require (`native-addon-resolver.ts:192`). `warmWasmAddons` (`native-addon-resolver.ts:238`) pre-imports the variants, and `bundleHasNativeAddon` (`native-addon-resolver.ts:266`) probes a bundle for a `.node` specifier. This table is the exact place where a package with no WASM build would need a new entry, and it is deliberately curated and pinned rather than generated, which tells us how the project wants to make such decisions.

### The reference implementation that already exists

`apps/tcp-relay/` is a standalone Node.js WebSocket-to-TCP relay. Its README documents the wire protocol: binary frames of `[1 byte type][8 bytes connectionId hex][payload...]`, with frame types `0x01` connect, `0x02` connected, `0x03` data, `0x04` close, `0x05` error, `0x06` listen, `0x07` listening, `0x08` accept, `0x09` unlisten, `0x0a` unlistened, `0x0b` destroy. `apps/tcp-relay/index.js` implements it with `ws` and Node's `net` module, and `apps/tcp-relay/README.md` is explicit that it is "intentionally minimal: one outbound connection per WebSocket message, no build step, no TypeScript" and "not production hardened".

This is already a host-backed workload transport. The browser opens a WebSocket to the relay, the relay opens a real TCP connection, and bytes flow both ways. `live.ts:392` shows the browser side: when `options.tcpRelay?.url` is set, `createNetShim` builds a `WebSocketTransport` instead of the in-realm `LoopbackTransport`. So a container's `node:net` already talks to a real Node process on the other side of a socket, and the connection id multiplexing model is a working precedent for exactly the kind of protocol a generalized workload transport would need.

Two things about it matter for this decision. First, it is a *byte* transport, not a *workload* transport: it knows how to open sockets, not how to run a build. Second, it is user-operated, not a service: the README describes it as a reference implementation with a per-IP rate limit and no TLS or auth.

### The shape of the proposal

The proposal under consideration is a seam, not a feature. Something in the shape of a `HostBackend` or `WorkloadTransport`: an interface the container can call, a host implementation that runs the workload (in a real Node process locally, or on a remote session server), and a result that comes back. The browser runtime stays the default. Nothing about the default path changes.

The point of a *seam* rather than a direct integration is that the shape of the host is open. A local Node process on the same machine, a remote session server the user runs, and a CI runner are all hosts, and they differ in latency, in how the container's files reach them, and in what the security boundary is. Deciding that now, before there is a second host, would be premature. But deciding *where* the seam goes is not premature, because getting it wrong means every host implementation has to be re-plumbed.

## Decision

**Proposed, not implemented.** The decision recorded here is narrow and deliberate: define the shape of the seam, place it in the existing architecture, and say explicitly what this ADR does not commit to.

### D1. The seam is a capability backend, not a new subsystem

A host-backed workload is expressed as a `WorkloadTransport`: a request/response interface that carries a command, its arguments, its stdin, and a way to stream stdout and stderr back, plus an exit code. It is registered through the existing capability-backend mechanism (`packages/node-runtime-shims/src/backend-registry.ts:22` `registration`), so it resolves through the same ordered-candidate list as `netBackend`, `dgramBackend`, and `tlsBackend` (`live.ts:349`, `live.ts:366`, `live.ts:387`), and it is discoverable by name in the same way ("host-workload", "tcp-relay", "loopback").

This is the load-bearing decision. It means the seam does not add a parallel composition model to bolo. It reuses the registry that ADR-0009 already identified as the canonical extension point, and it inherits the lazy-factory discipline documented at `backend-registry.ts:35-44`: a host transport is constructed when the seam first resolves, not at boot.

### D2. The workload surface is the WASM tool registry

The *command* surface is `registerWasmTool` (`packages/wasm-registry/src/registry.ts:18`). A `WasmTool` is already `run(args, stdin) -> { stdout, stderr, exitCode }` (`registry.ts:7`, `registry.ts:1`), which is the same shape a remote `parcel build` or `turbo run` needs. Registering `parcel` or `turbo` there makes them dispatchable by the container's existing command routing (`registry.ts:40`) with no new dispatch path, and it puts them next to `esbuild` and `swc` (`curated-tools.ts:576`, `curated-tools.ts:577`), which is where a user would look for them.

The distinction from a pure WASM tool is where the bytes come from. A WASM tool runs in the browser against the container's VFS. A host-backed tool runs in a Node process, which means the container's files have to reach it. This is the part that is genuinely hard and is explicitly deferred (see D5).

### D3. Native addons without a WASM variant get one more resolution step, not a new mechanism

`packages/wasm-registry/src/native-addon-resolver.ts:160-164` documents the current resolution order for a `.node` require: the variant table, then the `browser` field remap, then a catalogued error. `NATIVE_ADDON_WASM_VARIANTS` (`native-addon-resolver.ts:13`) is curated and pinned, with three entries: `argon2`, `lightningcss`, `bcrypt`.

A package with no WASM variant (`parcel`, `rspack`) cannot be resolved by adding a table entry, because there is no variant to point at. The honest outcome today is the catalogued `ERR_BOL_UNSUPPORTED_NATIVE_ADDON` (`native-addon-resolver.ts:192-198`), which names the variant that would have satisfied the require. That error is well-placed: it is the moment the browser runtime discovers the workload cannot run here. The proposal adds one step to this order, ahead of the error: *if a host workload transport is configured, and it offers this package, delegate the require to the host and return the host's exports.* No new error taxonomy, no new require path.

### D4. `apps/tcp-relay/` is the reference implementation, and it is generalized only where the generalization is free

The tcp-relay already proves the browser can drive a real Node process over a WebSocket (`live.ts:392`). It is the closest thing in the repo to a host-backed workload transport, and this ADR names it as such.

It is **not** generalized into a general workload protocol in this ADR. The reasons are concrete. The relay's frame vocabulary is socket-shaped: connect, data, close, listen, accept. A workload transport needs a different vocabulary: spawn a process, stream stdout, stream stderr, exit with a code. Those are not the same frames, and mapping one onto the other would mean the relay carries both, with the socket half unused for workloads. The relay also multiplexes by connection id with no notion of a session, a work directory, or a file transfer, all of which a workload transport needs. The relay's own README says it is intentionally minimal and not production hardened, and a generalized protocol needs authentication and authorization that the relay does not have today.

So: the relay stays what it is, and the generalized transport, when it is built, is a separate program. What the relay contributes is the *design precedent*: binary frames, a message type byte, ids for multiplexing, an explicit error frame (`0x05`) carrying `{code, syscall, address, port, message}`. A workload transport should follow that shape, and the relay's `relay.test.js` is the reference for how such a protocol gets tested.

### D5. What is explicitly out of scope

This ADR does not commit to any of the following, and each would need its own decision:

- **The file-transfer protocol.** How the container's VFS reaches a remote host is unsolved. The relay does not solve it either: its `connect` frame carries `{host, port}`, not files. The VFS is the hard part, because `VfsBus` is a two-layer store (`memfs` hot layer plus OPFS cold layer) with observable events, and reproducing its semantics on the far side of a socket is a project, not a feature.
- **Authentication and authorization.** The relay has a per-IP rate limit and no TLS. A host that can execute code and read a filesystem needs real auth, and the threat model (who is allowed to run arbitrary code on my machine) has to be settled before any transport ships.
- **A hosted service.** Whether bolo ships or operates a host is a business and operations decision, not an architecture one.
- **Multiple concurrent hosts, host discovery, and scheduling.** One configured transport, resolved once, is enough to start.
- **Making the browser runtime non-default.** The whole point of the seam is that the browser path stays the default and stays free. A workload that can run in the browser must keep running in the browser.
- **Any code.** This ADR is a document. There is no `WorkloadTransport` interface, no host implementation, no `parcel` or `turbo` host tool in the tree as a result of it.

### D6. What the browser runtime keeps doing

Every workload with a WASM or pure-JS story keeps its current path. `esbuild` stays a curated WASM tool (`curated-tools.ts:576`), `argon2`/`bcrypt`/`lightningcss` stay in `NATIVE_ADDON_WASM_VARIANTS` (`native-addon-resolver.ts:13-20`), and the variant table stays curated and pinned. A host transport is an *additional* candidate, consulted only when the in-browser path has already failed or has never existed.

## Consequences

**Pros**

- The compat matrix gains a principled path for lane C packages without pretending they are lane A. `parcel`, `rspack`, and `turbo` are skipped because no browser build exists; a host transport would let a user who accepts the trade-off run them, and the matrix would record them as "host-backed" rather than "unsupported".
- The architecture stays coherent. A host-backed workload uses the existing backend registry (`backend-registry.ts:45`), the existing tool dispatch (`registry.ts:40`), and the existing native-addon resolution order (`native-addon-resolver.ts:160-164`). There is no second composition model, which is the failure mode ADR-0009 was written to prevent.
- The security boundary is explicit rather than implicit. A host-backed workload runs real code with real filesystem access on a real machine. Making that a named, opt-in, configured capability, rather than an implicit fallback, is the safer default. Today the equivalent capability exists but is easy to miss: `apps/tcp-relay/` is a reference script a user may or may not run.
- The reference implementation already exists. The protocol shape (`apps/tcp-relay/README.md`) and its test style (`apps/tcp-relay/relay.test.js`) are a starting point, not a blank page.

**Cons**

- The file-transfer problem is unsolved and is the largest remaining unknown. Until the container's VFS can be materialized for a remote host, the seam only works for workloads whose inputs are small enough to pass inline, which excludes most real builds.
- A host-backed workload breaks the "everything is in the browser" promise that the project markets. A user who runs `turbo` through a host is running it on a machine with a real filesystem, real processes, and a real network position, and the container's isolation guarantees do not extend to it. The compat matrix will need a lane that says so explicitly.
- The seam adds a network hop and a failure mode that the browser-only path does not have: transport loss, host restarts, and version skew between the browser's expectations and the host's tool versions. `WasmTool` results are `(stdout, stderr, exitCode)` (`registry.ts:1`), which is a lossy summary of a process that might have produced a lot of output, a non-zero exit for a reason the tool does not explain, or a side effect on the host filesystem.
- The host is a new trust boundary that has to be documented, hardened, and versioned. The relay's own README warns it is "not production hardened"; a workload transport inherits that warning and then some, because it executes arbitrary code rather than proxying bytes.
- Two-tier execution stays ambiguous. `SandboxBackend` (`packages/runtime/src/sandbox-backend.ts:13`) means "run this code somewhere else, in a controlled tier". A host-backed workload means "run this workload somewhere else, on the operator's machine". These are different concepts and the naming should not be allowed to blur them. The sandbox seam stays as it is; the workload seam is a separate concept with a separate name.

**Honest assessment**

This is a proposal, and the honest summary is that the interesting half is unsolved. The architecture has a natural home for the seam, the registry machinery exists and works, the protocol precedent exists, and the compat matrix gives a crisp motivation. But the thing that makes a host-backed workload useful, getting the container's files to the host, has no design and no evidence in this repo. It is entirely possible that the correct answer turns out to be a much narrower seam than the one sketched here, for example "spawn a real Node process on the same machine and talk to it over stdio", with the VFS materialized to a temp directory by the host, and nothing remote at all. That would be a much smaller project and would serve most of the lane C cases.

## Alternatives considered

1. **Do nothing; tell lane C users to use Node.** Rejected as a complete answer, but it is the status quo and it is defensible. The counter-argument is that the user is already inside a bolo container with a VFS, an installed `node_modules`, and a build pipeline; "go run it on Node" throws all of that away. If the host transport can read the container's files, the difference between "run it here" and "run it on the host" shrinks to the file transfer.
2. **Ship WASM builds of everything in lane C.** Rejected as a plan; it is a wish. `package-expectations.json:25` says plainly that no published WASM build of parcel's Rust bindings exists, and `package-expectations.json:35` that turbo has no WASM or browser story. The project already does the achievable version of this: `NATIVE_ADDON_WASM_VARIANTS` (`native-addon-resolver.ts:13`) is the curated table of the cases where a variant does exist, and `esbuild-wasm` is the case where a whole binary has a WASM equivalent (`curated-tools.ts:576`). Where no variant exists, a table entry cannot help.
3. **Extend `SandboxBackend` to cover host-backed workloads.** Rejected. `SandboxBackend.run(code)` (`sandbox-backend.ts:14`) runs a snippet of code in a controlled tier and returns `{result, error}` (`sandbox-backend.ts:1`). A workload transport runs a build tool with a filesystem, a process, and a stream of output. They share a name and nothing else. Blurring them would make the sandbox tier's isolation guarantees ambiguous for exactly the workloads that must not have them.
4. **Generalize `apps/tcp-relay/` into a workload protocol.** Rejected for now, as argued in D4. The relay's frame vocabulary is socket-shaped and a workload needs a different one; the relay also has no session, work-directory, or file-transfer concept, and no auth.
5. **A `child_process` shim that spawns a real process.** Partly rejected. The existing `child_process` shim spawns a process *worker* in the browser realm, with a WASM registry dispatch underneath (`packages/node-runtime-shims/src/live.ts:288-306`). Making `child_process.execFile("turbo", ...)` mean "ask a host to run turbo" would overload a familiar API with a very different cost, failure, and trust profile, and it would hide the boundary from the user. A named seam is more honest than a magic `execFile`.
6. **A remote session server as the only host.** Deferred rather than rejected. It is the most capable host and the hardest to secure. D5 keeps it out of scope until the file-transfer and auth problems have answers.

## Evidence

- `packages/runtime/src/sandbox-backend.ts:13` — `SandboxBackend` interface; `:1` `SandboxRunResult`; `:28` `supportsSnapshots`.
- `packages/runtime/src/container-types.ts:22` — `BootOptions.sandbox`, the per-container injection point; `:21` documents the `IframeSandbox` default.
- `packages/node-runtime-shims/src/live.ts:183` — `LiveShimRegistryOptions`; `:212` `netBackend`; `:213` `dgramBackend`; `:214` `tlsBackend`; `:215` `workerThreadsBackend`; `:216` `nativeAddonLoader`; `:349` dgram resolution; `:366` tls resolution; `:373` worker_threads resolution; `:387` net resolution; `:392` the `tcp-relay` versus `loopback` choice.
- `packages/node-runtime-shims/src/backend-registry.ts:22` — `registration(name, create, protocols)`; `:45` `resolveBackend` with first-present-wins semantics; `:35-44` the lazy-factory and diagnostic-name contract.
- `packages/wasm-registry/src/registry.ts:18` — `registerWasmTool`; `:7` `WasmTool`; `:1` `WasmToolResult`; `:22` `resolveWasmTool`; `:40` `dispatch`.
- `packages/wasm-registry/src/curated-tools.ts:576` — `esbuild` registered as a curated tool; `:577` `swc`.
- `packages/wasm-registry/src/native-addon-resolver.ts:13` — `NATIVE_ADDON_WASM_VARIANTS`; `:160-164` the resolution order; `:192` the catalogued `ERR_BOL_UNSUPPORTED_NATIVE_ADDON`; `:238` `warmWasmAddons`; `:266` `bundleHasNativeAddon`.
- `apps/site/landing/public/results/package-matrix.json:55` (`esbuild`, lane A), `:111` (`parcel`, lane C), `:795` (`rspack`, lane C), `:807` (`turbo`, lane C).
- `apps/compat-harness/src/package-expectations.json:22-36` — the lane C entries; `:25` parcel has no published WASM build; `:30` rspack needs `@rspack/browser`; `:35` turbo has no browser story.
- `apps/compat-harness/src/package-runner.ts:11` — lane definitions (A, B, C).
- `apps/compat-harness/src/expected-fail.ts:28` — `isPlatformBound`, lane C excluded from the fixable-failure score.
- `apps/tcp-relay/README.md` — the relay wire protocol and its "not production hardened" warning; `apps/tcp-relay/index.js` — the implementation; `apps/tcp-relay/relay.test.js` — the protocol test.

## Cross-references

- Related: [ADR-0006](0006-sandbox-pivot-iframe.md) (the sandbox tier), [ADR-0008](0008-virtual-store-resolver-and-cas.md) (the VFS whose contents a host would need), [ADR-0009](0009-service-locator-considered.md) (why the backend registry, not a service locator, is the extension point).
