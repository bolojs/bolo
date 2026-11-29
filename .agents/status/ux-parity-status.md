# ux-parity status

Branch: `feat/ux-parity` (from origin/main @ 687a2ea)
Goal: catalog use-case UI/UX comparable to WebContainers/StackBlitz — same
capability level for terminal, file explorer, editor, preview; no crashes.

## Phase 1 — gap measurement (2026-11-29)

### Reference: StackBlitz (vitejs-vite-react-ts starter, chromium 1440×900)

Screenshots: `qa-evidence/reference/stackblitz-{vite-react,booted,editor-file}.png`.
DOM anatomy captured live (BootLoader container, TreeItem sections, xterm).

- **Layout**: top menu bar (40px) over `[ rail 48px | file explorer ~278px |
  editor/terminal mosaic | preview ~445px ]`. Editor and terminal are
  mosaic tiles with drag handles; terminal default bottom (~258px tall).
- **Boot UX**: while npm install runs, the preview tile shows a dedicated
  BootLoader section (progress copy) — the layout stays fully assembled;
  panels never disappear during boot.
- **Terminal**: real xterm (`.xterm` + helpers + screen + 15 rows), full
  bidirectional input, scrollback, copy/paste, `clear`.
- **File tree**: TreeItem sections with header rows (folder / "files"),
  click-to-open, dirty/unsaved dot on modified files, context actions
  (new file/folder, rename, delete) via header buttons + context menu.
- **Editor tabs**: per-file tabs in the mosaic editor tile, dirty marker,
  middle-click/× close, ctrl+S semantics.
- **Preview**: dedicated tile with its own URL bar + reload/open buttons.
- **Zero console errors** on load of the editor view.

### bolo surfaces audited (all driven live via playwright, screenshots in `qa-evidence/`)

| Surface | Boot flow observed | Panels | Console errors |
|---|---|---|---|
| `/ide` | template picker → npm install → vite dev → preview live; terminal narrates each step; status dot booting→installing→ready | file-tree / editor (CodeMirror) / preview / terminal (xterm) | **0** |
| `/app` | routes sidebar + request tab + editor + terminal; live SW serving | routes / editor / terminal / status bar | 1× vite dev-only `504 Outdated Optimize Dep` on cold server (dev-infra, not runtime) |
| `/sandbox` | instant boot, REPL + example chips + preview live | terminal / preview | 0 (same dev 504) |
| `/vibe` | chat + settings; LLM key gate | chat / preview | 0 |
| app-builder (example) | boots, mounts starter, npm install | chat / preview / code / terminal | see P0 below |

### Gap matrix (feature × {stackblitz, bolo})

| Feature | StackBlitz | bolo /ide | bolo /sandbox | app-builder | verdict |
|---|---|---|---|---|---|
| Interactive terminal (typing, history, ctrl-keys, scrollback, clear, copy/paste) | xterm full | xterm full (`ui/Terminal.tsx`: arrows/home/end/del/ctrl-a,e,k,u,w,l/c, history+stashed line, bracketed paste, stop button) | same | partial: history+backspace only, no cursor editing/ctrl-keys/mirror buffer | **gap (app-builder)** |
| Terminal prompt | shell PS1 | colored `~/project $`, REPL `>` | same | plain `$` | parity |
| File explorer tree | tree + context ops | tree (watch-synced, expand/collapse, active highlight, node_modules excluded) — **no create/rename/delete, no dirty dot, no icons/filter** | n/a | lazy-tree-view + filter box — read-only, no ops | **gap** |
| Editor | tabs, dirty, multi-lang | CodeMirror tabs, per-tab state, TS/JS highlight — **no dirty dot, no ctrl+S, JS-only highlighter (css/html/json unstyled)** | n/a | CodeMirror single doc, jsx+TS — no tabs/dirty/save key | **gap** |
| Editor→fs→HMR roundtrip | yes | yes (write→broadcastHmr→preview reload) | n/a | yes | parity |
| Preview pane | URL bar + reload + open-in-tab | iframe + BroadcastChannel reload — **no URL bar, no manual reload, no open-in-new-tab, no error overlay** | same | same | **gap** |
| Boot feedback | BootLoader panel + logs in terminal | status bar dot + labels, terminal narration, terminal disabled until ready | instant | status label | parity |
| Error surfacing | overlay + terminal | terminal (REPL errors dimmed), boot error status dot; preview runtime errors **not** surfaced as overlay | same | terminal | **gap** |
| Keyboard shortcuts | rich | terminal keys only; **no editor ctrl+S, no panel toggles** | same | none | **gap** |

### P0 findings (crash-proofing, playwright-observed)

1. **app-builder starter preview crashes on load** — `TypeError: Failed to
   resolve module specifier "react"` inside the preview iframe (starter
   `main.jsx` imports bare `react`; the served page never resolves it).
   Reproduced twice on a fresh context. Fix: serve deps through the vite
   server's dep graph or rewrite the starter to use esm.sh imports. Also
   the starter dev-dep `vite: ^8.0.0` / plugin-react pins look stale vs the
   landing templates (vite ^6, no plugin-react needed with the bolo
   BrowserViteServer).
2. Dev-only `504 Outdated Optimize Dep` + `ERR_ABORTED` noise on the
   landing dev server cold start (astro/vite optimizer) — not user-facing
   in production build; noted, not fixed here.

### Priorities for Phase 2 (user-impact order)

1. P0: app-builder starter preview crash (module specifier).
2. Preview pane parity (all subsites share `ui/Preview.tsx`): URL bar,
   reload, open-in-new-tab, error overlay — one component, four surfaces.
3. File explorer parity (`ui/FileTree.tsx`): create/rename/delete wired to
   VfsBus (`writeFile`/`mkdir`/`rename`/`rm` all exist), dirty markers via
   tab `dirty` flag (TabStrip already renders it), extension icons,
   filter box.
4. Editor parity (`ui/Editor.tsx`): dirty tracking + ctrl+S save affordance,
   css/html/json language packs.
5. Terminal parity in app-builder: port the landing Terminal's line editing
   (cursor movement, ctrl keys, bracketed paste) into the React component.

## Delivered

### Commits (branch `feat/ux-parity`)

| Sha | What |
|---|---|
| `0d6a39e` | Phase 1 gap matrix + reference/bolo screenshots |
| `67e6c65` | Preview chrome, file-tree ops, editor langs + dirty + ctrl+S, app-builder terminal parity |
| `60e3e59` | app-builder P0 crash-proofing (hooks order, premature preview navigation) |
| `d5fe0f8` | QA harness `scripts/qa-ux-flows.mjs` |

### Phase 2 — gaps closed

1. **Crash-proofing (P0)**
   - app-builder **blank page**: `Preview.tsx` had a `useCallback` *after* the
     `!controlled` early return — React unmounted the tree with "Rendered more
     hooks than during the previous render". Every hook now runs before any
     early return.
   - app-builder **preview 404 / ERR_BLOCKED_BY_RESPONSE**: `Preview` fell
     back to `/__preview/` when the container had not announced its URL yet,
     so the iframe navigated to a project that did not exist before
     `npm install` finished. It now renders an "installing dependencies"
     placeholder and mounts the iframe only once the URL exists; `App` also
     gates the preview on `status === "ready"`.
2. **Terminal parity** — the landing terminal was already at parity
   (xterm, history, ctrl-keys, bracketed paste, stop button). The
   **app-builder** terminal was output-only-ish; it now has full line
   editing (arrows, Home/End/Delete, Ctrl+A/E/K/U/W/L), history with a
   stashed line, bracketed paste, Ctrl+C copy/cancel and a bold echo of the
   submitted command.
3. **File explorer parity** — `subsites/ui/FileTree.tsx` gained create
   file/folder, inline rename, delete, per-extension glyphs, a filter box
   and dirty dots, all wired to the runtime fs
   (`vfs.writeFile` / `mkdir` / `rename` / `rm`). `/ide` keeps tabs in sync
   across renames and deletes. app-builder's tree got the same ops.
4. **Editor parity** — `subsites/ui/Editor.tsx` gained language packs
   (js/ts/jsx/tsx/css/html/json), a Ctrl/Cmd+S save handler and dirty
   markers on the tab bar. This also fixed a real bug: the update listener
   attributed edits to `props.activePath` instead of the state's own path,
   so typing in one tab wrote into another.
5. **Preview pane parity** — `subsites/ui/Preview.tsx` and the app-builder
   preview gained a URL bar showing the preview path, a manual reload, an
   open-in-new-tab button and a runtime-error overlay (the preview document
   is same-origin, so its failure is observable instead of a silent white
   screen).

### Phase 3 — QA evidence

`scripts/qa-ux-flows.mjs` drives all five catalog surfaces headless
(playwright-core, chromium) with the observability harness attached
(console / pageerror / requestfailed). Dev-server plumbing noise (504
"Outdated Optimize Dep", dev toolbar, favicon) is filtered; genuine runtime
errors fail the flow.

```
$ node scripts/qa-ux-flows.mjs
PASS ide — url=/__preview/
PASS app
PASS sandbox
PASS vibe
PASS app-builder
5/5 flows passed
```

What each flow asserts:

- **ide**: template picker → `npm install` → vite dev → `ready`; the preview
  iframe renders the template; preview chrome (URL bar + reload + new tab)
  is present; the file tree lists the mounted project; **create → rename →
  delete** a file through the tree; **type `echo ux-parity-ok` in the
  terminal** and see it echoed; zero console errors / failed requests.
- **app / sandbox / vibe**: boot state, preview iframe presence, console
  hygiene.
- **app-builder**: install finishes; the starter app renders in the preview
  ("Hello, world!"); preview chrome present; the Code tab mounts a
  CodeMirror editor over a real file from the tree; the terminal echoes a
  typed command; zero console errors.

Screenshots: `qa-evidence/qa-{ide,app,sandbox,vibe,app-builder}-*.png` +
`qa-evidence/qa-report.json`. Reference screenshots in
`qa-evidence/reference/`.

## Remaining / proposed issues

- **StackBlitz boot overlay** — StackBlitz shows a dedicated BootLoader panel
  in the preview tile while installing; bolo keeps the layout assembled and
  narrates the boot in the terminal + status bar (comparable, not 1:1).
  A dedicated overlay is a visual-language change, deliberately out of scope
  for this task.
- **Terminal split / multiple terminals** — StackBlitz supports several
  terminal tiles; bolo has one terminal per subsite.
- **File tree drag-and-drop** — StackBlitz supports moving files by drag;
  bolo's tree is click/ops only.
- **Editor multi-file diff / search & replace across files** — not
  implemented (CodeMirror's own search is available per file).
- **`examples/app-builder` uses a separate visual language** (shadcn-style
  tokens) from the landing design system. Kept as-is per the "do not
  redesign the visual language" constraint, but the two now share the same
  *behaviour*.
- **Dev-server-only noise** — the landing dev server emits
  `504 Outdated Optimize Dep` on a cold optimizer run. Dev-only, filtered by
  the QA harness; not a runtime bug.

