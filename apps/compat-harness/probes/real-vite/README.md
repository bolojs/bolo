# Real upstream Vite probes

In-browser probes executing upstream `vite` (not the adapter) inside a bolo
container. `runner.mjs` is a Playwright harness driver: it boots the compat
harness at `http://127.0.0.1:5199/`, installs the npm specs listed in its
`install([...])` call into the virtual container, executes a probe file as the
container entry, and prints exit code, output, and VFS markers.

Usage:

```bash
# terminal 1
cd apps/compat-harness && pnpm exec vite --port 5199 --host 127.0.0.1
# terminal 2 — copy runner.mjs and edit install([...]) specs per probe:
node runner.mjs <probe-file> <timeout-ms>
```

Adjust `install([...])` in a copy of the runner for the probe under test:

- `workflow.probe.mjs` — `["vite@8.4.1"]`; createServer + transformRequest +
  vite.build of a TS+CSS fixture (`REAL_VITE_WORKFLOW_PASS`)
- `react.probe.mjs` — `["vite@8.4.1", "react@19", "react-dom@19", "scheduler"]`
  (scheduler is a react-dom transitive dep the installer does not yet pull
  transitively — explicit spec works around it) (`VITE_REACT_BUILD_PASS`)
- `vue.probe.mjs` — `["vite@8.4.1", "vue@3", "@vitejs/plugin-vue"]`
- `svelte.probe.mjs` — `["vite@8.4.1", "svelte@5", "@sveltejs/vite-plugin-svelte"]`

First-run bundling of upstream vite + a framework plugin chain inside the
browser exceeds 30s; `BUNDLE_TIMEOUT_MS` in `packages/runtime/src/shell-service.ts`
is 90s for that reason. Subsequent runs hit the module cache.
