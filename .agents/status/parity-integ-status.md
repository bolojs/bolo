# parity-integ status

Branch: `feat/parity-integration` (from origin/main @ 687a2ea, includes PR #215)

## Delivered

### WS1 — harness robustness

- `CellStatus` gains `flaky` and `partial`; every cell records its `attempts` count.
- `src/core/retry.ts` — one automatic retry per probe. Pass-after-retry is recorded as
  `flaky`, never as a plain pass. `unsupported`/`skip` are never retried (a capability
  verdict is not a flake). If the retry reports `unsupported`, that verdict wins.
- `src/core/score.ts` — pure scoring. `unsupported`/`skip`/`error` are excluded from the
  denominator; `flaky` is evaluated but not a clean pass; `passRate` is `null` (not 0) when
  nothing was evaluated. Per-stage breakdown + probe deltas (the honest "where this runtime
  loses" set).
- `src/report.ts` — `buildReport(runs, env)` is now pure (env injected), `mergeRows` extracted,
  `browserEnv()` isolates the browser-dependent values.
- `src/runner.ts` — `RunOptions.timeoutScale` multiplies every probe deadline; boot deadline
  configurable; `resolveTimeoutMs` is exported and tested.
- PARITY-N004 pin strictness is configurable: `exact` | `major` (default `major`). The
  resolved-vs-pinned delta is *always* recorded in the cell data (`pinnedExact`), so a loose
  resolver is never hidden behind a pass. Runtime switch: `?n004=exact|major` or
  `window.__parityHarness.setPinStrictness(...)`; headless: `--n004`.
- `bin/run.js` — `--timeout-scale <n>` and `--n004 <exact|major>` flags.
- 35 unit tests (`src/core/retry.test.ts`, `src/core/score.test.ts`, `src/report.test.ts`,
  `src/probes/battery.test.ts`), wired into the root `pnpm test` via
  `vitest.config.ts` projects (`apps/parity-harness`).
- Verified `bin/run.js` end-to-end headlessly after the changes; fresh snapshot committed at
  `apps/parity-harness/results/latest.json`.

### WS2 — /compat integration

Data flow (mirrors the compat-harness → `packages.json` pattern):

```
apps/parity-harness/results/latest.json        (committed battery snapshot)
        │  apps/site/compat/scripts/build-parity.js
        ▼
apps/site/compat/src/data/parity.json          (scores, stages, timings, deltas, ux)
        │  ParityMatrix.astro / UxMatrix.astro
        ▼
bolojs.dev/compat
```

- `build-parity.js` is deterministic (regenerating produces a byte-identical file) and is
  wired into `pnpm --filter @bolojs/site-compat build` as `sync-parity`.
- `ParityMatrix.astro` — adversarial-first framing:
  - **"Where we lose"** first (probes a competitor passed and we did not), then **"Where we
    win"**. Both derived from the measurement, never hand-written.
  - Headline pass rate per runtime over **evaluated** probes only; a runtime with no data
    shows `—`, never `0%`.
  - **By stage** table (pass rate per stage per runtime).
  - Battery grid (probe × runtime) with per-cell duration and a
    pass/flaky/partial/fail/unsupported/not-measured legend.
  - Timings table compares only probes **every** timed runtime passed cleanly — an
    unsupported probe's 0 ms is never crowned as a win.
  - Methodology explainer: retry policy, exclusion rules, and the explicit statement that
    vendor boot-time/bundle-size claims are not included.
- `UxMatrix.astro` — the UX tradeoff matrix as "what it costs you to embed": license / API
  key / vendor account / required headers per runtime, per-use-case embedder steps and
  capability deltas, plus the honest wins / loses / not-verified-here summary.
- **No fabricated per-package competitor data.** The npm-package matrix stays bolo-only;
  comparative data exists only at the battery level.

### WS3 — legend + build

- `flaky` added to the shared status palette (`STATUS_COLOR` / `STATUS_LABEL`). Deliberately
  *not* added to `STATUS_ORDER` (the listing filter): the npm matrix never produces it.
- The package heat grid now renders a legend (`pass` / `partial` / `fail` / `unsupported` /
  not measured). The `.compat-legend` CSS existed but was never rendered.
- `pnpm build` green (18/18 tasks), `pnpm typecheck` green (30/30), `pnpm lint` green
  (pre-existing warnings only), `pnpm format` green, `pnpm test` green (192 files, 1862
  tests).

## Known gaps / follow-ups

- **Nightly CI for the parity battery is NOT built here** (explicitly out of scope). The
  snapshot is refreshed by a manual `pnpm --filter @bolojs/parity-harness preview` +
  `node apps/parity-harness/bin/run.js --out apps/parity-harness/results/latest.json` run.
  The plumbing (`build-parity.js` reads a committed JSON) is CI-ready; the job itself is the
  follow-up.
- PARITY-N006 (HMR roundtrip) is still `unsupported` for all three runtimes — needs the
  preview-iframe + WS wiring (Q1 in the plan).
- The parity battery is not yet published at its own URL (`bolojs.dev/parity`); it lives
  inside `/compat` for now.
- `flaky` currently never appears in a committed snapshot (the battery is stable in this
  environment), so the flaky rendering path is exercised by unit tests only.
- `apps/parity-harness/results/latest.json` is regenerated per run, so `git diff` churns on
  every refresh — same as the compat package matrix.
