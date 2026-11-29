# parity-integ status

Branch: `feat/parity-integration` (from origin/main @ 687a2ea, includes PR #215)

## Plan

- WS1 robustness: one automatic retry per probe; `flaky` recorded on pass-after-retry;
  `flaky` cell status in the results schema; pure logic (retry, scorer, snapshot
  builder) unit-tested with vitest; N004 records strictness honestly; probe timeout
  multiplier configurable; fresh headless run committed.
- WS2 integration: snapshot committed to `apps/site/compat/src/data/parity.json`;
  a `ParityMatrix.astro` visualization on /compat (battery grid + timings + honest
  "where bolo loses" framing + methodology explainer + unsupported/fail/flaky legend);
  UX tradeoff matrix rendered as "why choose bolo" section on /compat.
- WS3: legend wherever results render; `pnpm build` green.

## Delivered

(append per deliverable)

## Known gaps / follow-ups

- Nightly CI wiring for the parity battery is NOT built here (explicitly out of
  scope); the data file refreshes via manual `bin/run.js` runs for now.
- Per-package rows on /compat stay bolo-only by design; comparative data exists only
  at the battery level (no fabricated per-package competitor cells).
