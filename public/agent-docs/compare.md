# Compare · Shipyard Inference vs OpenRouter vs direct provider

Identical workload for every row: **1,000,000 input tokens + 1,000,000 output tokens** of the same model class. Prices are USD per 1M tokens. Sources and date checked are on every row. Unknowns are marked "Not stated" rather than guessed.

## Token prices

| Route | Model | Input /1M | Output /1M | Workload total | Source | Checked |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Shipyard Inference (auto-tiered) | `claude-haiku-4-5` (curated alias) | $1.00 | $5.00 | **$6.00** | Gateway config `app.ts:128`; matches [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-27 |
| Shipyard Inference (pinned, provider-native id) | `anthropic/claude-haiku-4-5-20251001` | $1.00 | $5.00 | **$6.00** | Gateway config `src/providers/hopscotch.ts:13` | 2026-11-27 |
| OpenRouter (token price only) | Anthropic Haiku 4.5 class | $1.00 | $5.00 | **$6.00** | [OpenRouter FAQ](https://openrouter.ai/docs/faq) — passes provider prices through with no token markup | 2026-11-27 |
| Direct provider (Anthropic) | Claude Haiku 4.5 | $1.00 | $5.00 | **$6.00** | [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-27 |
| Shipyard Inference (pinned baseline) | `claude-sonnet-4-5` | $3.00 | $15.00 | **$18.00** | Gateway config `app.ts:129` | 2026-11-27 |
| Direct provider (baseline) | Claude Sonnet 4.5 | $3.00 | $15.00 | **$18.00** | [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-27 |

## Payment / platform fees

| Route | Fee on inference | Fee on funding | Source | Checked |
| --- | --- | --- | --- | --- |
| Shipyard Inference | Pay per call in USDC over x402; no subscription or seats | Metered cost drawn from a USDC channel; one on-chain settle per channel close | Gateway rate config + `/pricing` settlement section | 2026-11-27 |
| OpenRouter | 0% token markup (provider prices passed through) | 5.5% Standard, 8% Business on credit purchases; 5% crypto; $0.80 minimum on Standard purchases per FAQ | [OpenRouter pricing](https://openrouter.ai/pricing/), [FAQ](https://openrouter.ai/docs/faq) | 2026-11-27 |
| Direct provider | List price | Not stated (billing is account-based; no x402 channel) | [Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing) | 2026-11-27 |

## Settlement-fee math (same $0.50 run)

One run of `gpt-4.1-nano` at 1M in + 1M out is **$0.50** at Shipyard's routed list price — metered off-chain from the channel, settled once on close. Buying $0.50 of credits at OpenRouter's quoted Standard 5.5% fee costs **$0.5275** ($0.53 rounded); at Business 8%, **$0.54**. OpenRouter's FAQ states a **$0.80 minimum** fee on Standard credit purchases, which would make a small purchase relatively expensive. Sources: [pricing](https://openrouter.ai/pricing/) and [FAQ](https://openrouter.ai/docs/faq), checked 2026-11-27. Full derivation also lives at `/pricing`.

## Where the other options are better

- **OpenRouter:** a much broader catalog (600+ models, multiple providers per model), a unified UI, aggregated billing and analytics, and budget/spend controls. If you need many vendors behind one account, that is a real advantage. It still passes provider token prices through without markup; the fee sits on credit purchases.
- **Direct provider:** first-party account relationship, native model-specific features and release cadence, and provider-side contractual options. If you only ever use one model and want the vendor's own contract, going direct is simpler.

## Reading the numbers honestly

- The sourced comparison uses a direct `claude-sonnet-4-5` call at $3/$15 as its baseline. At 1M in + 1M out, `claude-haiku-4-5` at $1/$5 is $6.00 vs $18.00 — up to ~67% on that comparison, with model choice part of the saving. Do not quote one figure as a guaranteed routing discount.
- A **same-tier pinned baseline may be lower**: `anthropic/claude-sonnet-5` is $2/$10 ([Claude API pricing](https://platform.claude.com/docs/en/about-claude/pricing), checked 2026-11-27) vs the $3/$15 baseline. Against that same-tier price, the saving from routing alone is smaller.
- Haiku 4.5 is $1/$5 under both ids (curated alias and provider-native). The alias carried a stale $0.80/$4 (the older Haiku 3.5 rate) until 2026-11-27, when it was corrected against Anthropic's pricing page. On Haiku 4.5 Inference is at provider list price, not below it.
- Shipyard Inference charges per call in USDC over x402. No subscription or seats.
- Provider list prices change. Re-check the linked sources and `GET /v1/models` before relying on any figure here.
