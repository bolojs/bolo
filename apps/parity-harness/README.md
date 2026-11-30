# @bolojs/parity-harness

Browser-run harness that executes the same behavioral probe battery against three browser Node.js runtimes — **bolo** (`@bolojs/runtime`), **WebContainers** (`@webcontainer/api`), and **almostnode** — and produces machine-readable comparative results plus a UX-level comparison.

## What it measures

- **Probe battery v0** (`src/probes/battery.ts`): 10 declarative probes covering cold boot, fs semantics, fs.watch, pinned npm install, Vite dev-server first transformed byte, iframe-observed HMR roundtrip, node:* builtins, subprocess exit codes, outbound HTTP, and teardown/reboot isolation.
- **UX matrix** (`src/ux-matrix.json`): embedder requirements (license, account, headers), steps-to-running, capability deltas, and an honest summary of where bolo wins and loses.

Results use the same `meta`/`columns`/`rows` schema as the compat harness so the frontend rendering path is reusable.

## Run it

```bash
# from the repo root
pnpm install
pnpm --filter @bolojs/parity-harness dev
# open the printed URL, press "Run battery"
```

Headless (requires a running dev server or preview):

```bash
pnpm --filter @bolojs/parity-harness preview &
PARITY_HARNESS_URL=http://localhost:4173 pnpm --filter @bolojs/parity-harness run -- --out report.json
```

Knobs: `--timeout-scale <n>` multiplies every probe deadline (useful on slow CI runners),
`--n004 <exact|major>` controls how strictly the PARITY-N004 version pin is judged (default
`major`; the resolved-vs-pinned delta is always recorded either way).

## Flake policy

Every probe gets exactly one automatic retry. A probe that passes on the retry is recorded
as `flaky`, never as a plain `pass` — the capability exists but the measurement is not
trustworthy. `unsupported` and `skip` verdicts are never retried.

## Results pipeline

The committed snapshot `results/latest.json` feeds the /compat site:
`apps/site/compat/scripts/build-parity.js` turns it into
`apps/site/compat/src/data/parity.json` (scores, per-stage scores, timing comparisons,
probe deltas, and the UX matrix). The nightly compatibility workflow runs the battery
headlessly and commits both files; a local refresh uses the same headless command with
`--out apps/parity-harness/results/latest.json`.

## Adding a probe

Add an entry to `src/probes/battery.ts`. Each probe declares `id` (PARITY-Nxxx), `stage`, `timeoutMs`, an optional `fixture` file tree, and a `run(ctx)` body that returns a measurement payload or throws. Throw `UnsupportedError` to mark a cell as unsupported rather than failed.

## Adding a runtime

Implement `RuntimeAdapter` (`src/types.ts`) in `src/adapters/` and add the factory to the list in `src/main.ts`. The runner handles boot timing, per-probe deadlines, and report merging.

## Notes

- The harness page must be cross-origin isolated (COOP/COEP) for both bolo and WebContainers; the vite config sends the headers.
- `almostnode` is MIT-licensed and runs same-origin trusted code; it has no hardened untrusted-code sandbox.
- WebContainers requires an API key for commercial use; the harness runs it without one (non-commercial evaluation).
