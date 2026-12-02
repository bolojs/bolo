---
title: Node compatibility census and divergence ledger
description: pyscriptc-inspired compatibility tracking for bolo's Node runtime.
---

# Node compatibility census and divergence ledger

Bolo should treat Node/libuv as the behavioral oracle without binding itself to Node's implementation. The model is deliberately similar to pyscriptc's CPython census: measure behavior by workflow-relevant semantics, pin accepted divergences, and make every remaining failure either a regression or an explicit ledger entry.

## Existing foundation

- `tests/differential/process-programs.ts` generates timer/process programs.
- `tests/differential/run.ts` executes real Node as oracle and bolo in Chromium as subject.
- `tests/differential/regressions/` pins minimized programs with expected Node output.
- `docs/internal/process-divergences.md` is the divergence ledger for inherent browser/oracle differences.

## Census lanes

Add probes in this order; each lane needs an oracle fixture, a browser execution, and either a pass, a regression pin, or a `BOLO-DIV-*` ledger entry.

1. **Event-loop phase census** — timers, immediates, nextTick, promise jobs, ref/unref, intervals, close callbacks, worker/child/server handles.
2. **Module-evaluation census** — top-level await on timers/immediates, pending module evaluation with refed handles, synchronous throw interaction, circular ESM/CJS interop. `tla-timer.mjs` is the first pin: Node runs the loop while the entry module is still evaluating.
3. **Filesystem census** — stat/lstat/realpath options, throwIfNoEntry, symlinks, file types, watchers, atomic rename, temporary files, large/binary IO.
4. **Package-resolution census** — exports/imports/browser fields, extension probing, self-references, nested node_modules, CJS/ESM interop, optional peer dependencies.
5. **Network/server census** — listen/connect lifecycle, upgrade/WebSocket, keep-alive, backpressure, DNS failure shape, external fetch where policy permits.
6. **Toolchain workflow census** — upstream Vite, Vitest/Jest, TypeScript, ESLint/Biome, npm scripts, backend frameworks. These consume the primitive lanes and should rarely be the first place a primitive incompatibility is discovered.

## Operating rules

- A primitive failure must be minimized before it is documented or fixed; integration failures are not ledger entries by themselves.
- Accepted divergence needs a browser-platform reason and a `BOLO-DIV-*` entry. Everything else is a bug or an unimplemented lane.
- Census probes should run nightly. Regression fixtures run in CI once browser startup cost is acceptable.
- `/compat` should expose lane status separately from npm-package matrix results, so users can distinguish runtime semantics from package-specific interop.

## Current lesson

The real-Vite spike exposed a module-evaluation event-loop deadlock. That class of bug belonged in lane 2, but the existing generator only produced CommonJS programs and therefore had no top-level-await coverage. The fix is tracked by `tests/differential/regressions/tla-timer.mjs`; expanding that lane is the immediate census spike.
