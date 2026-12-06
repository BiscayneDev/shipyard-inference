# Compare · Shipyard Inference vs OpenRouter vs direct provider

Identical workload for every row: **1,000,000 input tokens + 1,000,000 output tokens** of the same model class. Prices are USD per 1M tokens (catalog price version `2026-12-06-v2`). Sources and date checked are on every row. Unknowns are marked "Not stated" rather than guessed.

## Token prices

| Route | Model | Input /1M | Output /1M | Workload total | Source | Checked |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Shipyard Inference (auto-tiered) | `claude-haiku-4-5` (curated alias) | $1.00 | $5.00 | **$6.00** | Catalog `src/catalog/models.ts`; matches [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-28 |
| Shipyard Inference (pinned, provider-native id) | `anthropic/claude-haiku-4-5-20251001` | $1.00 | $5.00 | **$6.00** | Catalog `src/catalog/models.ts`; matches [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-28 |
| Shipyard Inference (Nous Portal route) | `anthropic/claude-haiku-4.5` | $0.80 | $4.00 | **$4.80** | [Nous Portal models API](https://inference-api.nousresearch.com/v1/models) (~20% under Anthropic $1/$5 list) | 2026-11-28 |
| OpenRouter (token price only) | Anthropic Haiku 4.5 class | $1.00 | $5.00 | **$6.00** | [OpenRouter FAQ](https://openrouter.ai/docs/faq) — passes provider prices through with no token markup | 2026-11-28 |
| Direct provider (Anthropic) | Claude Haiku 4.5 | $1.00 | $5.00 | **$6.00** | [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-28 |
| Shipyard Inference (pinned baseline) | `claude-sonnet-4-5` | $3.00 | $15.00 | **$18.00** | Catalog `src/catalog/models.ts`; matches [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-28 |
| Direct provider (baseline) | Claude Sonnet 4.5 | $3.00 | $15.00 | **$18.00** | [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-28 |

## Measured speed & quality benchmarks (Measured 28 November 2026)

Recorded live evaluation run (`node --import tsx eval/run.mts --live`, committed in `docs/2026-11-28-eval-results.md`, `n = 36` tasks: 12 coding, 12 tool-use, 12 reasoning):

| Configuration / Route | Workload & sample | Strict pass rate | p50 latency | p95 latency | Total metered cost | Recorded run |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `model: "auto"` (Shipyard Jev → OpenAI `gpt-4o-mini` / `gpt-4.1-mini`) | 36 tasks (12 code · 12 tool · 12 reason) | **97.2%** (35/36) | 1,637 ms | 9,360 ms | **$0.003934** | Measured 2026-11-28 (`docs/2026-11-28-eval-results.md`) |
| Pinned `claude-sonnet-4-5` (Direct Anthropic baseline) | 36 tasks (12 code · 12 tool · 12 reason) | **100.0%** (36/36) | 1,727 ms | 4,664 ms | **$0.105507** | Measured 2026-11-28 (`docs/2026-11-28-eval-results.md`) |
| Pinned `anthropic/claude-haiku-4-5-20251001` (Hopscotch prod window) | 4 live production calls (16,113 in + 548 out tok) | n/a (prod telemetry) | — | — | **$0.018853** | Measured 2026-10-22..2026-11-28 |

## Payment / platform fees

| Route | Fee on inference | Fee on funding | Source | Checked |
| --- | --- | --- | --- | --- |
| Shipyard Inference | Pay per call in USDC over x402; no subscription or seats | Metered cost drawn from a USDC channel; one on-chain settle per channel close | Gateway rate config + `/pricing` settlement section | 2026-11-27 |
| OpenRouter | 0% token markup (provider prices passed through) | 5.5% Standard, 8% Business on credit purchases; 5% crypto; $0.80 minimum on Standard purchases per FAQ | [OpenRouter pricing](https://openrouter.ai/pricing/), [FAQ](https://openrouter.ai/docs/faq) | 2026-11-27 |
| Direct provider | List price | Not stated (billing is account-based; no x402 channel) | [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-27 |

## Settlement-fee math (same $0.75 run)

One run of `gpt-4o-mini` at 1M in + 1M out is **$0.75** ($0.15 + $0.60) at Shipyard's routed list price — metered off-chain from the channel, settled once on close. Buying $0.75 of credits at OpenRouter's quoted Standard 5.5% fee costs **$0.79125** ($0.79 rounded); at Business 8%, **$0.81**. OpenRouter's FAQ states a **$0.80 minimum** fee on Standard credit purchases, which would make a small purchase relatively expensive. Sources: [pricing](https://openrouter.ai/pricing/) and [FAQ](https://openrouter.ai/docs/faq), checked 2026-11-28. Full derivation also lives at `/pricing`.

## Where the other options are better

- **OpenRouter:** a much broader catalog (600+ models, multiple providers per model), a unified UI, aggregated billing and analytics, and budget/spend controls. If you need many vendors behind one account, that is a real advantage. It still passes provider token prices through without markup; the fee sits on credit purchases.
- **Direct provider:** first-party account relationship, native model-specific features and release cadence, and provider-side contractual options. If you only ever use one model and want the vendor's own contract, going direct is simpler.

## Reading the numbers honestly

- The sourced comparison uses a direct `claude-sonnet-4-5` call at $3/$15 as its baseline. At 1M in + 1M out, `claude-haiku-4-5` at $1/$5 is $6.00 vs $18.00 — up to ~67% on that comparison, with model choice part of the saving. Do not quote one figure as a guaranteed routing discount.
- A **same-tier pinned baseline may be lower**: `anthropic/claude-sonnet-5` is $2/$10 ([Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing), checked 2026-11-27) vs the $3/$15 baseline. Against that same-tier price, the saving from routing alone is smaller.
- Haiku 4.5 is $1/$5 under both direct/Hopscotch ids (`claude-haiku-4-5` and `anthropic/claude-haiku-4-5-20251001`). The alias carried a stale $0.80/$4 (the older Haiku 3.5 rate) until 2026-11-27, when it was corrected against Anthropic's pricing page. On direct Anthropic and Hopscotch routes, Haiku 4.5 is at provider list price ($1/$5); on Nous Portal (`anthropic/claude-haiku-4.5`), Nous lists $0.80/$4.00 (`https://inference-api.nousresearch.com/v1/models`, checked 2026-11-28).
- **Measured live traffic & eval quality (checked 2026-11-28):**
  - **Production telemetry window (`2026-10-22` to `2026-11-28`, `n = 4` billed requests, `0` `model: "auto"` requests):** all 4 recorded production calls were pinned `anthropic/claude-haiku-4-5-20251001` via Hopscotch (16,113 input + 548 output tokens; metered cost `$0.018853` vs `$0.056559` against `claude-sonnet-4-5` list = 66.7%, and `$0.018853` = 0.0% against same-family Haiku 4.5 list). Because live `model: "auto"` sample size is `0`, Shipyard does not publish a live-traffic auto-routing discount figure.
  - **36-task live evaluation harness (`docs/2026-11-28-eval-results.md`, 2026-11-28, `n = 36` across 12 coding, 12 tool-use, 12 reasoning tasks):** `model: "auto"` passed **35/36 (97.2%)** at **$0.003934** total metered cost (p50 1,637 ms / p95 9,360 ms) vs pinned `claude-sonnet-4-5` passing **36/36 (100.0%)** at **$0.105507** (−96.3% cost on that workload, driven by model selection onto `gpt-4o-mini` and `gpt-4.1-mini`).
- Shipyard Inference charges per call in USDC over x402. No subscription or seats. The Router's published price version governs billing.
- Provider list prices change. Re-check the linked sources and `GET /v1/models` before relying on any figure here.
