# Hopscotch Parity II — "as good as hopscotchlabs.ai" Implementation Plan

> **STATUS (2026-11-27): COMPLETE except E.1** — Track A done (A.1–A.4 + gap fixes), B.1 request lookup w/ tested ZDR + D.2 TTFT/duration (`2416e0b`/`ee52ddc`, hardened `c917e47`), B.2 ZDR copy + operator lookup wiring `7d5f8be`, C.2 dashboard usage card `8ae40f6`, D.1 playground (top-level mount; portal 503-hold respected) `8c5ca3f` + polish `50c5489` (SSE flush-on-done, abort-path test, unpriced fallback, surface escaping), E.2 fee table `a831d7e`. 682 tests green. OUTSTANDING: (1) E.1 Hopscotch catalog sync — script scaffoldable but runnable ONLY with `HOPSCOTCH_API_KEY` from Vercel prod; (2) deploy: all new routes (/playground, /api/me/usage, /v1/requests/:id) are on main but need a fresh deployment to go live, and `scripts/migrations/2026-11-27-api-key-scope-columns.sql` MUST be applied before/at the keyed-Supabase deploy; (3) noted-by-review follow-ups: `app.use('*', cors({origin:'*'}))` pre-existing wildcard — tighten later.

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Close the remaining feature gaps between Shipyard Inference and Hopscotch's current marketing surface (Nov 2026), on our terms — appliance + x402 + Jev stay the differentiators; Hopscotch remains a friendly upstream, not a breadth rival.

**Architecture:** Everything lands inside the existing gateway/operator surface: spend policy in `src/gateway/spend.ts` + `config.ts`, request telemetry in `src/router/usage.ts` + `src/operator/`, portals in `app.ts` (consumer HTML) and `src/operator/`. No new services.

**Tech Stack:** TypeScript, Hono, Node 25, TDD via `node --import tsx --test test/<file>.test.ts` with `test/helpers.ts`. Full gate before any commit: `npm run build && npm run typecheck && npm test`.

**Context (verify live before executing — sibling agents ship here):**
- Parity I (Sept): Tracks 0–4 SHIPPED (see `docs/plans/2026-09-21-hopscotch-parity.md`). We have: outcome taxonomy + billing rules, project-level aggregate cap, BYOK ordering + `billed:false`, public `/catalog`, Hopscotch provider (`src/providers/hopscotch.ts`, `HOPSCOTCH_API_KEY`), Nous catalog sync (`npm run sync:nous`).
- Parity I deferred: playground (Track 5), hosted rollout.
- Hopscotch today markets: 500+ models, per-key AND per-teammate daily/dollar limits, per-minute rate ceiling, model-scoped keys ("GEMINI ONLY"), owner pause-all, request-ID lookup API, ZDR-by-default request logs, usage analytics with trends, model playground, TTFT comparison, zero-markup pricing.
- Known debt: `HOPSCOTCH_MODELS` in `src/providers/hopscotch.ts` is a stale hand-maintained ~6-model snapshot.
- Standing rules: agents request `model: 'auto'`; SSE telemetry only inside a valid OpenAI chunk shape (`choices: []`); mid-stream cutoffs never fail over; never `git add -A`; rebase before push (sibling agents).

---

## Track A — Spend controls to full Hopscotch depth

Our breaker (`src/gateway/spend.ts`) has per-key ceilings + a project aggregate. Missing versus their page: per-key **daily-window** limits shown to the user, **per-minute** rate ceiling, **key-scoped provider/model restrictions**, and operator **pause-all spending**.

### Task A.1: Per-key windowed budget with visible spend

**Files:** Modify `src/gateway/spend.ts`, `src/gateway/config.ts`; Test: `test/spend-breaker.test.ts` (extend).

**Step 1 (failing test):** A key configured with `{ ceilingUsd: 5, windowMs: 86400000 }` blocks the first request only after its recorded spend within a rolling window passes the ceiling; the 402 body includes `spent: <number>`, `limit: 5`, `resetsAt: <ms>` so portals can render "$15.20 / $18.00".
**Step 2:** Run — expect FAIL (no `resetsAt`/`spent` in body).
**Step 3:** Implement: window rollover already exists (`windowStart` reset at line ~107); extend the 402 payload and the `SpendStore` projections. Reuse the project-cap branch style; cap discriminator in the body becomes `cap: 'key' | 'project' | 'rate'` (A.2 adds the third).
**Step 4:** `npm run typecheck && npm test` — PASS. **Step 5:** Commit `feat(gateway): per-key windowed budget with visible spend`.

### Task A.2: Per-minute rate ceiling (default $50/min, configurable)

**Files:** `src/gateway/spend.ts`, `src/gateway/config.ts` (`GatewayConfig.spend.ratePerMinute?: { ceilingUsd: number }`); Test: extend `spend-breaker.test.ts`.
TDD: estimate cost of an incoming request against the trailing-60s recorded spend — `cap: 'rate'` in the 402. Free/zero-cost requests (Ollama) never trip it (matches "free traffic never blocks"). Fail-open on exact estimation failure; never refuse a $0 bill.

### Task A.3: Key-scoped restrictions (`model allow-list` / provider pin)

**Files:** `src/gateway/keys.ts` (key metadata gains `allowedProviders?: string[]` / `allowedModels?: string[]`), `src/router/router.ts` (filter candidates at `plan()`), `src/gateway/serve.ts` (440-style refusal listing the allowed scope); Test: `test/key-scope.test.ts`.
TDD: a key with `allowedProviders: ['google']` refused before any attempt → outcome `rejected_pre_flight`, cost $0; `auto` requests with no allowed scope behave identically to today (default undefined = unrestricted). Wire `explicitModelHints` AFTER scope filtering so a pinned model outside the scope is also refused.

### Task A.4: Owner pause-all + portal toggle

**Files:** `src/gateway/server.ts` (kill-switch flag in operator state), operator SPA spend card gets an owner-only "Pause all spending" button; Test: paused gateway returns 503-with-`cap:'paused'` for every billable request, $0 traffic still passes.

---

## Track B — Request-ID lookup + ZDR statement

We already emit `x_shipyard` receipts; Hopscotch's edge is "look up any request by its ID" and an explicit zero-data-retention promise.

### Task B.1: `GET /v1/requests/:id`

**Files:** Create `src/gateway/requests.ts`; wire into `src/gateway/server.ts`; Test: `test/request-lookup.test.ts` — after a streamed chat whose body was fully consumed, `GET /v1/requests/<id from x_shipyard.receipt>` returns model, provider, tokens, `costUsd`, `outcome`, `billed`. No prompt/response content is ever persisted (assert the stored record has no such keys — this is the ZDR guarantee, tested not promised).
**Auth note:** same bearer auth as chat; a key can only look up its OWN requests unless operator token is presented.

### Task B.2: ZDR copy on `/pricing` + docs

**Files:** Modify `app.ts` `/pricing` template (it renders live from candidates — add the retention line to the template function, not a const), create `docs/zdr.md`: model/tokens/cost/timing are retained; content never is. Grep `public/` + operator copy for stale billing language in the same push (standing rule).

---

## Track C — Usage analytics with trends

We have a feed and `/api/me`; Hopscotch shows per-surface spend with direction (e.g. "agent $148 · +61%").

### Task C.1: Usage rollups endpoint

**Files:** Create `src/router/usage-rollup.ts` (buckets events from `src/router/usage.ts` by `surface` label — fall back to unknown when clients send none; honor the `x-dinghy-task-class` header we already ingest), `GET /api/me/usage?window=7d`; Test: seeded events → per-surface totals + delta vs previous window.

### Task C.2: Dashboard usage card

Modify the `/dashboard` server template (`app.ts`) to render surface rows with deltas from C.1. Verify in-process: scratch `.mts` that imports `app` and asserts on `GET /dashboard/` HTML (deploy-time curls are flaky — per skill).

---

## Track D — Playground (un-parked; now ship it)

Track 5 of Parity I. With HS as a live provider and the browser x402 payer proven, a playground is a free win, and "test one prompt on up to three models side by side" is table stakes on their page.

### Task D.1: Playground route on the chat portal

**Files:** Modify `examples/chat-portal/` (route + component) and `app.ts` consumer-route registration **before** `app.route('/', operator)`; Test: route returns 200 with `operatorTokens` set and no bearer (the app-level-route trap). Runs the SAME prompt against N≤3 selected models via the `auto`-bypassing explicit-model path, showing TTFT, tokens, `costUsd` from `x_shipyard` — every test call is a real, billed call (the billing-rule demo). SSE telemetry must ride valid OpenAI chunk shapes.

### Task D.2: TTFT capture

**Files:** `src/gateway/serve.ts` (record ms-to-first-token end-of-stream), surfaced in the receipt and playground cards; extends the TTFT positioning story (Hopscotch advertises 2.2× faster TTFT — we measure ours honestly per provider). Test: mock provider streaming two chunks → `ttftMs` present on receipt; `$0` first-chunk-before-flush case yields `ttftMs: null`.

---

## Track E — Catalog breadth, honest and automated

### Task E.1: Refresh HOPSCOTCH_MODELS from live `/v1/models`

**Files:** `src/providers/hopscotch.ts`; create `scripts/sync-hopscotch-catalog.mts` mirroring `scripts/sync-nous-catalog.mts` (writes `src/catalog/hopscotch.generated.ts`, curated keys override generated in the `DEFAULT_PRICING` spread order — generated FIRST). Run once blocked on `HOPSCOTCH_API_KEY` — it lives in Vercel Production only; pull scope from the operator or run when the key is present. Test (no key needed): merge order — a curated price survives the spread.

### Task E.2: Comparison page vs OpenRouter (positioning, not features)

**Files:** `/pricing` template gains a fee table: Shipyard x402 drawdowns at list price + channel settle vs router-percentage fee. One hour of copywriting, no code features. Anchors the "no markup" story they lead with.

---

## Suggested order

1. E.1 (unblocks catalog breadth; may run idle until key available) and C.1 — pure logic, file-disjoint, parallelizable wave one.
2. Track A (A.1 → A.2 → A.3 → A.4) — the "agent in a loop" story to full depth.
3. B.1 → B.2 — small, high-trust.
4. D.2 → D.1 — TTFT first (receipt dependency), then the playground on top.
5. C.2, E.2 — presentation last, after the data exists.

**Standing gates:** every task ends `npm run build && npm run typecheck && npm test`; live smoke `node dist/gateway/bin.js --config ./local.gateway.config.mjs` for anything touching `dist/` (health check accepts 401). Update the Lighthouse skill's Phase status table when a track ships.
