# CJS-interop repro probes

Small probes for the npm-matrix interop failures, runnable with the
real-vite runner harness (`../real-vite/runner.mjs` shape) by swapping the
install spec to the package under test.

Status as of 2026-12-03 (post-#229 exports-map/realpath/hoisting work):

| probe | result |
|---|---|
| zod | PASS (exit 0, parse + error-issue shape correct) — fixed by #229 |
| yup | FAIL — `[MISSING_EXPORT] "getter" is not exported by property-expr` — the CJS static-analysis interop class (rolldown cannot see property-expr's exports through its CJS shape) |
| semver | FAIL — `Cannot read properties of undefined (reading 'module.exports')` at `__bc_cjsNs` in the bundle runtime — circular-require initialization order bug in the CJS wrapper |
| sucrase | probe written, measurement pending |
