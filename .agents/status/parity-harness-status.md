# parity-harness status

Branch: `feat/parity-harness` (from origin/main @ 67ee88a)

## Delivered

- Package skeleton: `apps/parity-harness` (vite dev+build, COOP/COEP headers, tsconfig, bin).
- `RuntimeAdapter` interface + three adapters: Bolo (public `@bolojs/runtime` API only),
  WebContainer (`@webcontainer/api@1.6.4`), Almostnode (`almostnode@0.2.14`).
- Probe battery v0: 10 declarative probes (`src/probes/battery.ts`).
- Runner with per-probe timing; `unsupported` first-class, distinct from `fail`.
- Results schema mirrors compat-harness (`meta`/`columns`/`rows`) in `src/report.ts`.
- UX matrix (`src/ux-matrix.json`) + rendered section on the harness page.
- Headless entry `bin/run.js` (playwright-core; CI wiring out of scope).
- README.

## Known gaps / follow-ups

- PARITY-N006 (HMR roundtrip) throws UnsupportedError: needs live preview iframe + WS wiring (Q1).
- PARITY-N005 (vite dev server boot): bolo's vite dev server is the container's built-in
  BrowserViteServer (auto-started at boot, preview at `<sw-scope>/__preview/`), so the
  "spawn npm run dev → first byte" flow differs from WC/almostnode; the probe reads the
  ready banner from spawn output, which may need a bolo-specific tweak after first live run.
- Probe battery has NOT been executed end-to-end yet (no browser in this environment);
  expect first-run fixes for path/fixture details per adapter.
- PARITY-N010 uses bolo's singleton `boot()`; second-generation boot works sequentially but
  is untested live.
- almostnode adapter maps argv → shell string (`just-bash` semantics); quoting edge cases
  possible.
- No unit tests yet in this package (runner/probe logic is pure and testable — follow-up).

## Fixes needed elsewhere

- None so far. The harness only consumes public `@bolojs/runtime` exports.
