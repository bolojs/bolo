# unkernel assessment — can bolo benefit?

Research date: 2026-12-06. Repo: https://github.com/pithings/unkernel (Pooya Parsa / pi0, of unjs/nuxt fame — high-quality provenance). Method: source read of README/SDK/third-party docs, not yet execution.

## What it is (verified facts)

Linux 7.x compiled to a single wasm module with a **real MMU** (Sv48 page tables, `arch/wasm` port grown from linux-wasm) — fork, mmap, copy-on-write, threads, signals, epoll, cgroups, overlayfs all behave as on hardware because they run the same compiled kernel code. Only user programs are emulated: unmodified aarch64 Linux binaries (plus x86-64 via box64/qemu-user), executed by their own `kwemu` CPU with an aarch64→wasm JIT for hot code.

- Boot to /init ~70ms, Alpine prompt in ~0.3s; ~10MB page download; 48MiB minimum guest memory
- fork+exit+wait ~60µs (native ~70µs, qemu-system ~1.2ms); syscalls ~170ns — the kernel path runs at wasm speed; CPU-heavy userland pays the emulation tax (`apk add python3` ~3.4s)
- Runs real Node/npm, Python, OpenSSL, curl straight from Alpine/Debian package repos
- Embeddable TypeScript SDK (`unkernel` on npm, MIT; kernel GPL-2.0): pty terminals, 9p host mounts, vsock streams, zero-copy shared memory, **host commands** (guest programs calling into JavaScript), OPFS/IndexedDB persistent disks, HTTP-range lazy distro images, snapshot/restore, tailscale join
- GPU: Wayland/X11 apps render through WebGL2/WebGPU (virgl) — Firefox-in-a-page territory

## Hard constraints (the fine print)

1. **JSPI is a hard requirement** — `WebAssembly.Suspending/promising`; boot throws without it. As of research date JSPI ships in Chromium only; Firefox in development, Safari absent. unkernel is effectively Chromium-only, versus bolo's broader engine support.
2. **Networking has no magic** — in-browser guests reach the internet through a Wisp websocket proxy (same fundamental constraint as bolo's tcp-relay), or tailscale. The kernel's real TCP/IP stack still can't open raw sockets from a browser tab.
3. **Distro images must be self-hosted** — release assets aren't CORS-fetchable; extra hosting weight (Alpine erofs image ~tens of MB lazy-ranged).
4. **Licensing is split** — SDK MIT, kernel wasm GPL-2.0. Fetching the kernel blob at runtime as a separate program is the clean integration shape; embedding it into bolo's npm packages would entangle GPL distribution obligations.
5. SMP uses one Web Worker per CPU with SharedArrayBuffer — cross-origin-isolation requirements overlap with what bolo's sw-sandbox already manages.

## Benefit candidates (ranked by leverage)

**1. child_process escape hatch — the strongest fit.** bolo's deepest compat pain is process semantics: the execa async hang (#343), jest worker farms, lifecycle-script correctness. unkernel offers real fork/exec/stdio/signals at near-native cost. Integration shape: when a probe/tool needs *real* processes, route spawn to a guest node binary over the SDK's pty/vsock bridges, bridging stdio across the machine boundary. Adversarial read: this is not free — stdio bridging serializes across realms (no shared JS objects), guest memory costs 48MiB+, and the first spawn pays boot (~0.3-1s) unless a machine is kept warm. But it converts a class of "impossible" into "slower" — and correctness-first beats hang-forever.

**2. Architectural validation / prior art.** Several unkernel design decisions independently confirm bolo's: worker-per-execution-unit, OPFS persistence overlay (their read-only-distro + ext4-upper overlay mirrors vfs-bus's memfs+OPFS layering), lazy range-fetching of large assets (compare snapshot chunking #288), host-commands as the guest→host bridge (compare VfsBus). Worth mining deeper: their 9p host-mount protocol is a battle-tested shape for vfs bridging, and kwsparse images/http-range disks map onto the npm-tarball-fetch problem.

**3. The "real machine" compat ceiling story.** For the compatibility matrix, unkernel reframes lane-B: instead of documenting "jest worker farms unsupported," we could measure the same probe inside a guest and report honestly about what works at what cost. Differentiator vs WebContainers too — they don't ship a real kernel.

**4. node:net/tcp-relay interplay.** Their wisp-proxy approach and our tcp-relay solve the same problem; theirs is more mature (tailscale integration!). Possibly adoptable protocol ideas even without the kernel.

## Adversarial POVs against adoption

1. **It's a computer, not a runtime.** bolo's value prop is node-semantics *in the page's JS realm* — direct DOM access, shared objects, vite dev servers serving the page itself. Guest programs can never do that; data crosses the machine boundary serialized. unkernel complements rather than replaces the shim layer. Anyone proposing "just run everything in the guest" reintroduces exactly the isolation bolo exists to avoid.
2. **The emulation tax cuts both ways.** Pure-JS tooling (typescript, eslint, rolldown-in-wasm) runs in bolo at V8/wasm-native speed. The same tools as aarch64 Linux binaries in-guest pay multi-x emulation overhead. For the 90% case bolo is *faster*; unkernel wins only where correctness requires real kernel semantics.
3. **JSPI gates the audience.** Shipping unkernel as a required dependency would regress bolo to Chromium-only. Any integration must be optional/lazy with a shim fallback.
4. **Weight**: 10MB kernel + 48MiB guest memory + distro image fetching, versus bolo's few-hundred-KB shim layer. On the matrix-harness path this multiplies cost per probe.
5. **GPL kernel in the supply chain** — even fetched at runtime, some conservative users will flinch. Must stay strictly optional.
6. **Overlap risk**: large parts of what unkernel runs inside the guest (real node!) duplicate what bolo runs in-page. Two parallel node execution stories could confuse the product narrative unless positioned cleanly: bolo = in-realm node semantics; unkernel = the real-machine escape hatch.

## Dependencies angle

The tree is unusually self-contained — pi0's style: zero runtime deps in the SDK. Notables: (a) **JSPI** is the true platform dependency (gating everything); (b) **kwemu** is their own aarch64 JIT-capable CPU — the crown jewel, not reusable without the kernel; (c) **linux-wasm** (Joel Severin) is the arch/wasm ancestor — upstream of the kernel port, worth watching independently; (d) virglrenderer/Mesa-in-wasm for GPU — irrelevant to bolo's core but proof that WebGPU/Vulkan bridging works; (e) box64/qemu-user for x86 binaries — mature emulation prior art; (f) Zig as build tooling for native-side pieces. Nothing in the dependency tree is directly liftable into bolo, but the *protocols* (9p-over-vsock, wisp, host-commands) are all implementable shapes.

## Verdict

**Benefit yes — as an optional escape-hatch backend, not a foundation.** Recommended lanes in order: (1) spike: boot the SDK standalone in our harness and measure real-node-in-guest timing vs in-page probes — data before architecture; (2) design doc: `spawn` fallback routing through a warm guest machine for the process-semantics cases, behind an opt-in flag; (3) mine the 9p/vsock/wisp protocols for vfs-bridge and tcp-relay improvements adoptable today. Do NOT bet the shim layer on it — the JSPI gate, the weight, and the realm-crossing serialization are structural.
