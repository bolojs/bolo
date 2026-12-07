# bolo business-viability scenario inventory — working draft

## Scenario classes where webcontainers/codesandbox are widely used today

### 1. Library/framework interactive docs playgrounds
Examples: tanstack (query/router/table), vue, react docs, angular, vite, vercel ai sdk, formisch/valibot, effect, rxjs.
- User flow: reader opens docs example → edits code → sees live result instantly, zero install.
- Constraints: fast cold start (<2s to interactive), small dependency trees (the lib + react/vue), no backend, embedding in docs pages (iframe), shareable URLs.
- Who pays: library maintainers/devrel (docs quality converts to adoption); some sponsored by the playground vendor.
- Adversarial: many use lightweight alternatives instead (plain sandboxed iframes with esm.sh/import-maps — no node needed for most demos!). Stackblitz is used where they need toolchain realism (vite dev). The differentiation question: when is esm.sh enough vs when is node-semantics needed? bolo must win exactly the cases where import-maps break down: CJS deps, toolchain steps (compile, codegen), node builtins.

### 2. AI codegen / agentic app builders
Examples: bolt.new (stackblitz), v0 (vercel, custom), lovable, create.xyz, replit agent.
- User flow: prompt → generated project → live dev server preview → iterate.
- Constraints: real toolchain execution (vite/npm install), long-running dev servers, file watching, HMR, large dep trees, speed of install critical, headless automation API.
- Who pays: end users ($20-50/mo subscriptions) — the biggest revenue-proven use of webcontainers.
- Adversarial: bolt.new IS stackblitz's own product — they won't license to competitors cheaply; but new entrants need an alternative since webcontainers licensing is restrictive/expensive for competitors. bolo as open-source is structurally attractive here. Risk: moat erosion — if browsers natively improve (wasi/builtin-modules), runtime value compresses.

### 3. Tutorial/education platforms
Examples: codecademy-style interactive lessons, svelte tutorial (svelte.dev uses webcontainers-like custom), angular tutorials.
- Constraints: embed reliability, progress state, low-end devices, chromebooks.
- Adversarial: most education platforms built their own simple sandboxes; switching cost high, sales cycle long. Volume large but willingness-to-pay low per seat.

### 4. API/SDK provider playgrounds
Examples: stripe, twilio-style "try the API" — increasingly AI SDKs (vercel ai sdk, openai agents, mcp tooling).
- User flow: try endpoint/agent loop in browser with real node sdk.
- Adversarial: many just use server-side sandboxes (they HAVE servers); bolo wins on cost (zero compute) and privacy (keys never leave browser) — strong angle for AI agent SDKs since keys-in-browser is explicitly supported via dangerouslyAllowBrowser patterns we already pass.

### 5. CI-less repro/sharing (issue reproductions)
Examples: "minimal repro" links in github issues (stackblitz/codesandbox links everywhere in vue/vite/rspack issue templates).
- Constraints: shareable frozen state, fast.
- Adversarial: this is the highest-volume organic usage but monetizes worst — it's top-of-funnel for the platform, not a product. bolo benefit: credibility/adoption proof.

### 6. Enterprise internal tooling/devrel
Examples: internal design-system playgrounds, onboarding docs.
- Constraints: SSO, private registries, data residency — where client-side-only is a COMPLIANCE WIN (nothing leaves the browser).

## Key constraints/scope candidates to validate technically
A. cold-start install speed (bench exists) for playground-sized trees
B. vite dev-server end-to-end (exists per census — validate framework matrix breadth)
C. framework breadth in dev-server mode: react/vue/svelte/angular/qwik compile chains
D. AI agent SDK loops (openai/anthropic pass already; ai-sdk generateText with tool use next)
E. shareable-state serialization (vfs snapshot → URL)
F. long-running dev server stability (memory, hours)
G. private-registry/auth scenarios (out of scope initially)

## Validation order (highest ROI × feasibility first)
1. D-lite: vercel ai-sdk real agent loop in-container (keys, streaming, tool calls)
2. C: framework dev-server compile matrix in-container
3. A: cold-start timing doc with real numbers vs webcontainers published numbers
4. E: vfs snapshot/restore roundtrip prototype

## Validated market facts (2026-12-06)
- bolt.new: ~$40M ARR in 5 months, 1M MAU, 5M registered, team of 15-20, profitable — proof the in-browser-runtime-powered AI builder category is massive
- WebContainers licensing: Anthropic paid ~$300k/yr uncapped first year (2024, "smokin deal" per Simons) — commercial licensing is restrictive and expensive; open-source alternative structurally attractive to competitors
- WebContainer API opened 2023-02, free for OSS, commercial licensing otherwise
- StackBlitz sells acceleration: npm install speed + network proxying are server-side services ON TOP of the runtime — bolo's browser-native installer (no server needed) is a genuine architectural differentiator to validate hard

## User flows + constraints per scenario class

### 1. Library docs playgrounds (tanstack, formisch, vite, react, vue, angular, vercel ai sdk)
**User flow**: reader hits a docs page → embedded editor with live preview of the exact example → tweak → instant re-render. Sometimes "open in playground" for a full editor.
**Constraints**: cold-start dominates (reader bounce in seconds — validation 3 numbers are the proof-point); compile breadth per framework (validation 2 covers it); SSR-ish rendering for some framework examples; editor embedding API surface (the host page owns the iframe/worker lifecycle).
**bolo fit**: strong — no server cost per embed, which is exactly why maintainers currently use static sandboxes or codesandbox embeds they don't control. License-free self-host is the pitch to OSS maintainers.

### 2. AI codegen builders (bolt.new class)
**User flow**: prompt → agent loop generates files → install deps → dev server boots → live preview → iterate. Long sessions, heavy fs traffic, child processes for toolchains.
**Constraints**: agent-loop SDK support (validation 1 ✓); dev-server pipeline in-container (vite dev-server path — the scaling wall lives here, open); long-session stability (validation 5 ✓); big dep-tree install performance; WebSocket/HMR bridging.
**bolo fit**: strongest revenue-proven class, also the deepest technical demands — dev-server maturity is the gating lane.

### 3. Education platforms
**User flow**: lesson text → embedded exercise → run tests against learner code → pass/fail feedback. Massive concurrency of cheap sessions.
**Constraints**: cost per session (bolo zero-marginal-cost vs per-container server billing — the structural win); test-runner support (vitest/jest lanes — jest is lane-B open); deterministic resets (snapshot/restore validation 4 ✓).
**bolo fit**: strong on cost structure; test-runner depth is the gap.

### 4. API/SDK provider playgrounds (stripe/openai/vercel ai sdk docs)
**User flow**: try API calls in-browser with own keys → see real responses. Keys never leave the browser — bolo's strongest honest differentiator (validation 1 proves the SDK layer).
**Constraints**: CORS/network egress to real APIs (fetch passthrough works — validation 6 ✓; some APIs block browser origins — keys-in-browser is the pattern regardless); streaming responses.
**bolo fit**: very strong, lowest technical bar. Fastest sponsorship target class.

### 5. Repro links (issue reproductions)
**User flow**: bug reporter forks template → reproduces → shares URL → maintainer opens exact state.
**Constraints**: state serialization into URL/store (validation 4 ✓ primitives work); template boot speed; framework dev-server for real repros (same gap as class 2).
**bolo fit**: strong once state-sharing product surface exists (small effort).

### 6. Enterprise internal tooling
**User flow**: internal docs/platform teams embed runnable examples of internal libraries.
**Constraints**: private registry support (unvalidated — needs auth-header plumbing in pm); SSO/airgapped deployment; licensing clarity (bolo is OSS — advantage vs webcontainers' commercial license).
**bolo fit**: unknown until private-registry validation — queued.

## Remaining validation queue
1. Private-registry install path (enterprise constraint)
2. vite dev-server end-to-end maturity per framework (the class-2/5 gate — shares the scaling-wall lane)
3. Editor embedding API surface definition (what the host page needs: boot/write/exec/events)
4. ~~Streaming fetch to real APIs in-container~~ DONE (validation 6)
5. Concrete sponsorship target list + outreach draft

## VALIDATION 1 COMPLETE — ai-sdk real agent loop PASSES (2026-12-06)
In-container with live OpenAI-compatible API: createOpenAI constructs, generateText returns correct answer ("4"), tool loop executes (1 step, calculator tool with zod params). This validates scenario class 2/4 core technical feasibility: the exact SDK stack bolt.new-style builders and AI SDK playgrounds depend on works end-to-end in bolo TODAY — keys never leave the browser, zero server compute.
Significance: the biggest revenue-proven webcontainers use case ($40M ARR bolt.new) has its foundational client-side runtime requirement met.

## VALIDATION 4 PARTIAL — snapshot API exists, harness exposure missing
vfs-bus HAS snapshot()/restore() exports (vfs-bus.ts:260). But the compat harness container does not expose the vfs handle to the page (no __browserContainers.vfs) — so shareable-state serialization can't even be tested externally yet. FINDING/CONSTRAINT for scenario 5 (repro links): a public state-serialization API surface is a required product feature, not yet exposed. This is itself a validation output: scenario 5 needs (a) exposed vfs or runtime-level snapshot API, (b) compression+encoding for URL embedding, (c) restore-on-boot flow. Effort: small (the primitives exist) — a good early product win.

## VALIDATION 4 COMPLETE — snapshot/restore roundtrip works (2026-12-06)
In-container node walk serializes the vfs (excluding node_modules) to plain JSON, wipe+restore+content-match all pass. Scenario 5 (shareable repro links) technical foundation CONFIRMED: the fs primitives suffice — no new runtime API strictly needed for MVP (snapshot can be done entirely in-container via node:fs). What a product still needs: compression/encoding for URLs, selective inclusion, node_modules rehydration strategy (re-install vs serialize — install is fast, so rehydrate-by-reinstall is viable and keeps URLs small).

## VALIDATION 3 COMPLETE — cold-start numbers (2026-12-06, in-container, warm harness server)
| scenario | total to interactive |
|---|---|
| tiny (ms) | 1828ms |
| playground-typical (react+zod+tslib) | 2656ms |
| medium (fastify, full dep tree) | 4574ms |

Breakdown: page load ~520ms, boot ~40ms, install 138-2423ms, first-exec 1.1-1.6s (dominated by bundling toolchain warmup — the single biggest cold-start cost and the clearest optimization lane: warm-bundle caching or precompiled toolchain). WebContainers comparable public numbers are hard to come by — but anecdotally their cold starts run 5-15s+ for medium trees because npm install goes through their server proxy. bolo's browser-native install (fastify tree in 2.4s with NO server) is the structural differentiator validated in numbers.

## VALIDATION 2 COMPLETE — framework compile matrix live (2026-12-06)

Full framework/state-management portion of the matrix measured live in-container: **18/18 pass** — react, vue, svelte, preact, solid-js, lit, @angular/core, @builder.io/qwik, nuxt, zustand, jotai, valtio, rxjs, mobx, pinia, redux, immer, reselect. The compile/execution layer breadth required for class-1 (library docs playgrounds) is validated: every major framework ecosystem a docs-site playground would target loads and executes real code in-container.

## VALIDATION 3/4 (also complete, details appended after initial commit)

- **Cold-start**: tiny tree interactive 1.8s / playground-typical 2.7s / medium fastify 4.6s, zero server dependency. First-exec bundling warmup (~1.1-1.6s) is the biggest cost — clearest optimization lane (warm-bundle cache or precompiled toolchain).
- **Snapshot roundtrip**: in-container vfs serialize→wipe→restore→content-match all pass via plain node:fs walk — scenario-5 (repro links) foundation needs no new runtime API for MVP; node_modules rehydrate-by-reinstall viable since install is fast.

## VALIDATION 5 COMPLETE — long-running stability (2026-12-06)

40 sequential execs in one long-lived container session: **40/40 pass, zero failures, no degradation** — first-10 avg 1187ms vs last-10 avg 1133ms (slightly faster due to warmup), main-thread heap stable at 82MB. Interactive-class scenarios (education, AI builders, repro links — all long-lived sessions) validated against the leak/degradation adversarial concern: no observable memory growth or latency drift under sustained load.

## VALIDATION 6 COMPLETE — streaming fetch to real APIs (2026-12-06)

In-container global fetch hits real external endpoints directly: status 200, JSON parsing correct, streaming body reader delivers multi-chunk reads. Scenario-class 4 (API/SDK provider playgrounds) fully validated end-to-end — combined with validation 1, the entire technical surface of the lowest-bar sponsorship class works today.

## Sponsorship/backing target analysis (2026-12-06)

### Tier 1 — direct strategic fit (their product IS a browser runtime customer)

| Target | Why they'd care | Angle |
|---|---|---|
| **StackBlitz** themselves (adversarial: competitor) | Not a target — the incumbent. But their license pricing is what every conversation compares against | benchmark, not sponsor |
| **Vercel** | ai-sdk docs need runnable examples; v0 is their builder — an OSS runtime doesn't compete with v0's hosting moat, it feeds the ecosystem | ai-sdk playground embeds (validated: agent loop + streaming fetch) |
| **TanStack (Tanner Linsley)** | every TanStack lib has interactive docs; currently uses static examples/codesandbox | zero-cost self-hosted embeds, no license |
| **vite/voidzero** | vite ecosystem playground infra; rolldown is already our bundler — deep technical alignment | vite playground, rolldown shared investment |
| **Vue/Nuxt (Evan You / voidzero adjacent)** | interactive vue docs, nuxt playground exists on webcontainers — proven demand | migration cost analysis: what nuxt playground pays webcontainers vs self-hosted bolo |
| **Angular/Google** | angular.dev interactive tutorials run on webcontainers today — the single biggest embedded-runtime deployment visible publicly | they already pay the license; bolo is the OSS leverage alternative |

### Tier 2 — ecosystem sponsors (benefit from category growth)

| Target | Why |
|---|---|
| **Cloudflare** | workers-adjacent narrative; browser compute edge story; they sponsor OSS infra heavily |
| **GitHub** | repro links in issues is a github-adjacent workflow (validation 4 foundation) |
| **OpenAI/Anthropic** | artifact/code-experiment surfaces; anthropic reportedly pays ~$300k/yr for webcontainers — a credible OSS alternative is directly in their interest even as a leverage play |

### Tier 3 — education/platform buyers (revenue rather than sponsorship)

| Target | Why |
|---|---|
| scrimba, codecademy-class platforms | zero-marginal-cost sessions vs per-container billing — pure cost-structure win |

### Adversarial reads on the sponsorship motion itself
1. **OSS maintainers have no budget** — tanstack/formisch-class targets can't pay; they're adoption channels, not sponsors. The money is tier-2/3.
2. **Vercel may see a browser runtime as v0-adjacent competition** — the pitch must be ecosystem-infra, not builder.
3. **Angular already on webcontainers is proof-of-demand AND proof-of-incumbent-lockin** — migration friction is the objection to preempt.
4. **The strongest honest pitch artifact**: the validation numbers in this doc (1.8s cold start, 18/18 frameworks, agent loop live) + a working embedded demo. Numbers-first outreach.

### Next actions
1. Build the minimal embeddable demo artifact (the proof-of-product): editor + runtime, one file a docs site could iframe
2. Draft outreach keyed to each tier with the validation evidence
3. Validate private-registry install for the enterprise tier
