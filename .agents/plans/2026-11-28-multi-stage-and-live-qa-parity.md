# Multi-stage plan: remaining compat work + live QA parity environment

Date: 2026-11-28. Status: draft. Inputs: `.agents/notes/2026-11-18-handoff-to-vps.md`, memory notes (`.agents/notes/memory-2026-11-18/`), `2026-11-07-webcontainers-parity-releases.md`, `2026-11-10-compat-roadmap.md`, VPS state verified 2026-11-24 and 2026-11-28.

## Where we actually are (verified 2026-11-28)

- origin/main: `67ee88a`, +12 over `ba65919` — 2 handoff-doc commits + 10 nightly matrix CI commits, no code changes.
- The three VPS sessions (launched 2026-11-18, time-boxed 3h) are all dead. Salvageable state on `own-agents@ovhcloud:~/src/bolo/.worktrees/`:
  - `preset-adr` — branch `feat/vite-preset-complete`, 3 commits ahead, clean: `95167aa` sw.js+_headers emit, `da7cc4b` SW dedup refactor, `986657d` ADR-0010 host-backed workloads. **Done, unpushed.**
  - `bundler-wedge` — branch `fix/bundler-wedge-probes`, no commits; uncommitted probe-run artifacts: regenerated compat JSON + `BUNDLE_TIMEOUT_MS` 30s→300s experiment in `shell-service.ts`. **Triage, don't merge as-is.**
  - `vite-probe-fix` — branch `fix/vite-probe-rolldown`, zero commits, scratch only. **Stalled at start; work never happened.**
- Untriaged VPS leftovers: `delegate-b` worktree (dirty, no unique commits) and `npm-fails` worktree stash (111 lines of module-shim WIP in `module-shim.ts` + `live.ts`).
- Compat posture from the handoff: node-core 156/166 (94.0%), lane A empty; npm 99 pass / 8 fail / 4 skip of 111. Failure classes: vite (rolldown native binding), jest/webpack/zod/linkedom (bundler wedge), yup/semver/sucrase (MISSING_EXPORT/CJS interop), ws (probe quirk), parcel/rspack/turbo (lane C forever).

## The two tracks

This plan runs two tracks in parallel:

1. **Track C — compat and architecture**: finish the npm-failure classes, ship the vite-preset, implement ADR-0010.
2. **Track Q — live QA parity environment**: a continuously-running comparison harness that exercises the same probe battery against bolo, WebContainers, and almostnode (extensible to BrowserPod/Nodebox), published live, feeding both marketing honesty and engineering prioritization.

Track Q is the force multiplier: it converts `/compat` from a self-graded scoreboard into a comparative one, gives every Track C fix an immediate before/after delta against the market leaders, and operationalizes the positioning wedge (openness + honest numbers) from the parity-releases plan.

---

## Track Q — live QA parity environment

### Design principles

- Same probe battery, three runtimes, one scorer. Probes are behavioral, not self-reported: boot timing, fs write/read roundtrip semantics, `npm install` of pinned fixtures, spawn + dev-server-ready, HMR roundtrip, outbound fetch, process exit semantics.
- WebContainers is exercised through its real public API (`@webcontainer/api`, free tier is fine for QA; it requires COOP/COEP — the harness host already sends them). Its license restricts production embedding, not benchmarking; still, we never scrape or automate their commercial UI — API only.
- almostnode is MIT and npm-installable; embed directly.
- bolo is exercised through the published `@bolojs/*` surface — not internal APIs — so the QA env doubles as a consumer-integration test of our own npm artifacts.
- Everything runs browser-side in the harness; orchestration mirrors the existing nightly compat-harness CI pattern.

### Q0 — parity harness skeleton (S, foundation)

Location: `apps/parity-harness/` (new, modeled on `apps/compat-harness`).

- Probe spec format: declarative JSON per probe (`id`, `stage`, `fixture`, `timeout`, `assert` shape) so new probes are data, not code. Reuse the BOLOxxxx diagnostic-code registry idea from the parity-releases plan; allocate a `PARITY-Nxxx` namespace for probe ids.
- Runtime adapter interface: `interface RuntimeAdapter { boot(): Promise<void>; mount(tree): Promise<void>; spawn(cmd, args): Promise<ProcHandle>; teardown(): Promise<void> }` with three implementations: `BoloAdapter` (npm `@bolojs/runtime`), `WebContainerAdapter` (`@webcontainer/api`), `AlmostnodeAdapter` (`almostnode`).
- First battery v0 (10 probes, pinned fixtures):
  1. cold boot to interactive (timed),
  2. fs write/read/`readdir`/`stat` semantics,
  3. `fs.watch` / watch-event delivery,
  4. install `react`+`react-dom` pinned tarball fixture,
  5. install `vite` pinned + dev server boot to `server-ready`/first-byte,
  6. HMR roundtrip (edit file → preview update),
  7. run a node script using `node:path`/`node:fs`/`node:crypto`/`node:events`,
  8. `child_process`/`spawn` of a subscript with exit code propagation,
  9. outbound `fetch`/`node:http` GET against the harness itself,
  10. teardown + reboot isolation (state leakage check).
- Results schema matches the compat-harness shape (`meta`, `columns`, `rows`) so the frontend work is reusable.
- Deliverable: manual-run harness producing JSON; one HTML report page.

### Q1 — always-on environment (M, the "live" in live QA)

- Nightly CI job (extend the existing compat nightly workflow): runs the battery headless via Playwright against all three runtimes, commits results to `apps/site/parity/src/data/`, exactly the packages-matrix pattern.
- Published page `bolojs.dev/parity` — Astro subsite like `/compat`, honest per-probe cells (pass/fail/unsupported + timing), with the "unsupported" state being first-class (e.g. almostnode lacking a feature is information, not zero).
- Warm interactive instance: a deployed page where a visitor (or an agent with playwright) can trigger a single probe run live — extends the `/probe` endpoint idea (PR #212) to a comparative demo. This is also a marketing asset: "don't trust our numbers, run them."
- Alerting-lite: nightly job files/updates a GitHub issue when a runtime's aggregate score moves by more than a threshold (up OR down — tracking WebContainers' improvements is as important as catching our regressions).

### Q2 — depth battery (M, after Q1 stable)

- Extend toward the showcase corpus from the parity-releases plan (TanStack examples etc.) as parity fixtures: the same `install → dev-start → render → hmr` staging, scored across runtimes.
- Add performance probes: install wall-time, dev-server cold-start, HMR latency percentiles — the numbers the release notes policy requires anyway.
- Candidate additional lanes: BrowserPod, Nodebox if its license permits QA use, Nodepod (MIT lane as a second open-source reference).

### Q3 — feed-back loop (ongoing)

- Every Track C fix PR must include the parity delta in its description (the harness makes this one command).
- Monthly parity review: which gaps are (a) closing, (b) structural (native addons), (c) newly opened by competitors. Feeds the board.

---

## Track C — compat and architecture stages

Ordered by dependency, each stage parallelizable internally per the workstream rule (one agent per workstream, disjoint file sets).

### C0 — salvage and close out the VPS work (S, unblock everything)

1. Push `feat/vite-preset-complete` from the VPS (or re-create locally by cherry-picking the 3 commits over ssh), open PR, review against the handoff's design notes, merge. This lands the vite-preset emit work AND the ADR-0010 draft.
2. Triage `bundler-wedge` worktree: the regenerated compat JSON is worthless (code unchanged); the `BUNDLE_TIMEOUT_MS` 300s experiment is a diagnostic hack, not a fix — discard both unless the diff reveals intent. Decision recorded, worktree removed.
3. Triage `delegate-b` and `npm-fails` stash: extract the 111-line module-shim WIP into a patch file committed to `.agents/notes/` or a `wip/` branch, then remove worktrees.
4. Housekeeping: confirm no other stranded state; the VPS returns to a clean baseline for future delegation.

### C1 — vite probe: the rolldown alias (M, highest single-package value)

The fully-diagnosed design is in the handoff ("The vite fix design") — no re-derivation needed:

- Host publishes same-origin `@rolldown/browser` URL; `bundle.ts` gains an alias plugin modeled on `nativeAddonVariantPlugin` (`bundle.ts:1293`) rewriting bare `rolldown` + subpaths to that URL as external; registered before `vfsPlugin`; esm.sh fallback retained when no URL provided.
- Verify loop documented in the handoff (flock build, COOP/COEP dev server, single-package probe).
- Delegation candidate: same shape as before but with the corrected expectation that the session must commit incrementally, not only at the end.
- Success: vite probe passes; expect follow-on MODULE_NOT_FOUND for esbuild/yaml/jiti/tsx — those are separate ledger entries, not scope creep.

### C2 — MISSING_EXPORT / CJS-interop class: yup, semver, sucrase (M)

- `yup` → `property-expr` named-export shape; `semver` → `__bc_cjsNs` reading `undefined.module.exports`; `sucrase` → oxc transform warnings escalating to errors.
- Same class as the winston/dompurify/tsc interop work (plan 2026-11-12) — reuse those patches as patterns. Touched packages: `wasm-registry` bundler interop layer primarily.
- Success: three more matrix passes, no regressions.

### C3 — bundler wedge: jest, webpack, zod, linkedom (L, hardest)

- jest: `@unrs/resolver-binding-wasm32-wasi` cross-origin Worker from esm.sh — same-origin serving mechanism (generalizes the C1 mechanism; consider a general "wasm-bindings served same-origin" host API rather than per-package hacks).
- webpack/zod/linkedom: needs fresh diagnosis — the delegated session died before producing findings. First deliverable is a diagnosis doc per package, then fixes.
- Honest-fallback: any package that resists gets a lane-B ledger entry with a real reason rather than a timeout.

### C4 — ws probe resolution (XS)

Either lane-B entry with honest reason (browser build has no WebSocket export) or probe rewrite against `node:http`. Half a day at most.

### C5 — ADR-0010 implementation: HostBackend/WorkloadTransport (L, architecture)

- Starts only after C0 merges (the ADR draft lands there).
- Likely generalizes `apps/tcp-relay/`; design review against `2026-11-13-lane-b-backend-seams.md` and the pluggable-backend-registries research first.
- This is the structural answer to the lane-B class (browser-impossible APIs backed by opt-in host services).

### C6 — release-train alignment (parallel, ongoing)

The R0/v0.x train from `2026-11-07-webcontainers-parity-releases.md` is the governing release policy; Track C items feed v0.4.0 (compat as a product) and Track Q IS the comparative half of that release's story. Re-baseline the corpus score once C1–C3 land.

---

## Sequencing and staffing

```
Week shape (agent-waves, not calendar):
C0 ──┬── C1 ──┐
     └── C2 ──┼── C3 ── C5 (after ADR merge)
Q0 ── Q1 ── Q2 (parallel throughout; Q1 needs nothing from Track C)
C4 anywhere (XS filler)
```

- Wave 1: C0 + Q0 in parallel (disjoint: VPS/ops vs new `apps/parity-harness`).
- Wave 2: C1 + C2 in parallel (`wasm-registry` alias plugin vs interop layer — verify disjoint before launch; if both touch `bundle.ts` interop, sequence them) + Q1.
- Wave 3: C3 diagnosis + Q2 + C4.
- Wave 4: C3 fixes, then C5 design review.

## Delegation lessons applied (from the Nov 18 failure)

- Delegated sessions must commit incrementally with WIP commits, not only at completion — the vite-fix session produced zero salvageable output in 3h.
- Close-out prompts must include "push branch even if incomplete, with a status section in the PR body draft."
- The `/tmp/*.out.md` sentinel pattern failed silently; prefer in-repo status files in the worktree (committed) so progress is `git fetch`-visible from any device.
- Re-armed watchdogs per the delegation rules; STALL threshold means kill + relaunch with remaining-items prompt, as documented.

## Success metrics

- npm matrix: 99 → 105+ pass of 111 (vite, yup, semver, sucrase + partial wedge class).
- Parity dashboard live at `/parity` with nightly refresh; first comparative numbers published in release notes.
- Zero stranded VPS state; every future delegation produces fetch-visible progress.
