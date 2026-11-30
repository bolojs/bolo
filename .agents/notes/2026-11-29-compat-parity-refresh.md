# Refreshed multi-stage plan: compat closure + parity oracle hardening

Date: 2026-11-29. Supersedes the sequencing in `2026-11-28-multi-stage-and-live-qa-parity.md` (C0/Q0/Q1 are done). Oracle/validator: the **catalog (npm matrix) + compat parity grid** — every Track C PR steers toward rows where WebContainers passes and bolo fails, and markets rows where bolo leads only once measurements are trustworthy.

## Verified state (2026-11-29, origin/main `a83f936`)

- C0, Q0 done: vite-preset sw.js emit + ADR-0010 draft (#213), parity harness in `apps/parity-harness/`, comparative results published on `/compat` via `ParityMatrix.astro` (#217).
- npm matrix (nightly 111 pkgs): **107 pass / 9 fail / 6 unsupported**. Fails: vite, jest, webpack, zod, linkedom, yup, semver, sucrase, **sass (unplanned new failure)**. `ws` unknown. Unsupported forever-class (lane C): parcel, rspack, turbo, os, util, dns.
- Parity grid: bolo 8/10 pass. bolo leads WC on fs.watch (WC unsupported) and outbound fetch (WC fail, almostnode 45s timeout).
- Two data-quality bugs undermine the oracle itself:
  - `PARITY-N006` (HMR roundtrip) unsupported on **all three** runtimes — probe gap, not product gap.
  - `PARITY-N005` bolo dev-server boot 9ms — implausible; measuring the wrong thing.
  - `parity.json` is refreshed manually (`--out`), **not wired into `.github/workflows/compat-harness.yml` nightly**.

## Stages (waves; each branch maps 1:1)

### Wave 1 (parallel, disjoint)
- **W1a — `fix/vite-nightly-red`** (S): #214 alias fix landed 11-28 yet the 11-29 nightly shows `vite: fail`. Reproduce locally (flock build, COOP/COEP dev server, vite probe). If it passes locally it's a CI/environment delta (esm.sh URL resolution, cache, cross-origin headers); if not, the fix is incomplete. Highest signal, cheapest.
- **W1b — `fix/parity-harness-calibration`** (XS–S): fix N006 to run a real edit→preview HMR roundtrip (bolo subsite already does this, so the probe can); instrument N005 to measure actual dev-server cold boot (spawn → first byte); wire the parity run into the nightly workflow alongside the package matrix. Do this early — it sharpens the oracle used to judge all later waves.

### Wave 2
- **W2 — `fix/cjs-interop-yup-semver-sucrase`** (M, = old C2): MISSING_EXPORT class in `wasm-registry` interop layer. Known shapes: yup → `property-expr` named-export shape; semver → `__bc_cjsNs` reading `undefined.module.exports`; sucrase → oxc transform warnings escalating to errors. Reuse the winston/dompurify/tsc patches from plan 2026-11-12 as patterns. Expected: 107 → 110.

### Wave 3
- **W3a — `docs/wedge-diagnosis`** (M, = old C3 diagnosis): one diagnosis doc per package for sass (unplanned — triage first), jest, webpack, zod, linkedom. Then fix or honest lane-B ledger entry ("unsupported with a reason", matching the WC-comparison posture). jest entry point: `@unrs/resolver-binding-wasm32-wasi` cross-origin Worker — candidate general "wasm-bindings served same-origin" host API.
- **W3b — `fix/ws-probe-resolution`** (XS, = old C4): lane-B entry or probe rewrite against `node:http`.

### Wave 4
- **W4 — `feat/adr-0010-host-backend`** (L, = old C5): HostBackend/WorkloadTransport implementation. Review against `2026-11-13-lane-b-backend-seams.md` + pluggable-backend research; likely generalizes `apps/tcp-relay/`. Structural answer to lane-B; directly improves parity rows WC wins (outbound fetch, spawn semantics).

### Ongoing policy (Q3, make it explicit in PR templates)
- Every Track C PR description includes before/after matrix + parity delta (one harness command).
- WC column = oracle: prioritize WC-pass/bolo-fail rows; only market bolo-lead rows (fs.watch, boot time, fetch) after W1b makes timings trustworthy.

## Success metrics
- npm matrix: 107 → 112+ pass of 111 counted (vite, yup, semver, sucrase + wedge class).
- Parity grid: N006 measured on all three runtimes; N005 timings credible; nightly-refreshed without manual `--out`.
- Zero unexplained fails: every remaining fail has either an open fix branch or a lane-B ledger entry with a reason.
