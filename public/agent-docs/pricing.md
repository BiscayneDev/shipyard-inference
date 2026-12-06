# Pricing · Shipyard Inference

Pay per call in USDC over x402. No subscription or seats. No markup: each call draws down the metered provider rate. The Router's published price version (`2026-12-06-v2`) governs billing, and every receipt stamps both `priceVersion` and the exact `model` id served — pinned requests never substitute another model.

## Routed model rates (per 1M tokens)

Rates come from the single sourced catalog (`src/catalog/models.ts`, price version `2026-12-06-v2`). The live authority is `GET /v1/models` and `/pricing` on this deployment. Where a route (such as Nous Portal) meters ~20% below vendor list price, the vendor list rate is shown as a reference column — with zero markup, that saving is yours. Each row also declares its upstream privacy/ZDR qualification (`qualified`, `provider_default`, `pending`, or `not_qualified`).

| Model | Route | Tier | Input /1M | Output /1M | Cache read /1M | Vendor list /1M | Context | Source | Checked | ZDR |
| --- | --- | --- | ---: | ---: | ---: | --- | ---: | --- | --- | --- |
| `gpt-4o-mini` | openai | economy | $0.15 | $0.60 | $0.075 | same | 128,000 | https://developers.openai.com/api/docs/pricing.md | 2026-11-28 | provider_default |
| `openai-main/gpt-4o-mini` | hopscotch | economy | $0.15 | $0.60 | $0.075 | same | 128,000 | https://developers.openai.com/api/docs/pricing.md | 2026-11-28 | provider_default |
| `google-aistudio/gemini-3.1-flash-lite` | hopscotch | economy | $0.25 | $1.50 | $0.025 | same | 1,048,576 | https://ai.google.dev/gemini-api/docs/pricing | 2026-11-28 | provider_default |
| `claude-haiku-4-5` | anthropic | economy | $1.00 | $5.00 | $0.10 | same | 200,000 | https://platform.claude.com/docs/en/about-claude/pricing | 2026-11-28 | provider_default |
| `anthropic/claude-haiku-4-5-20251001` | hopscotch | economy | $1.00 | $5.00 | $0.10 | same | 200,000 | https://platform.claude.com/docs/en/about-claude/pricing | 2026-11-28 | provider_default |
| `anthropic/claude-haiku-4.5` | nous | economy | $0.80 | $4.00 | $0.08 | $1.00 / $5.00 | 200,000 | https://inference-api.nousresearch.com/v1/models | 2026-11-28 | provider_default |
| `openai/gpt-4.1-mini` | nous | standard | $0.32 | $1.28 | $0.08 | $0.40 / $1.60 | 1,047,576 | https://inference-api.nousresearch.com/v1/models | 2026-11-28 | provider_default |
| `gpt-4.1-mini` | openai | standard | $0.40 | $1.60 | $0.10 | same | 1,047,576 | https://developers.openai.com/api/docs/pricing.md | 2026-11-28 | provider_default |
| `google-aistudio/gemini-3.5-flash-lite` | hopscotch | standard | $0.30 | $2.50 | $0.03 | same | 1,048,576 | https://ai.google.dev/gemini-api/docs/pricing | 2026-11-28 | provider_default |
| `anthropic/claude-sonnet-4.5` | nous | standard | $2.40 | $12.00 | $0.24 | $3.00 / $15.00 | 1,000,000 | https://inference-api.nousresearch.com/v1/models | 2026-11-28 | provider_default |
| `claude-sonnet-4-5` | anthropic | standard | $3.00 | $15.00 | $0.30 | same | 200,000 | https://platform.claude.com/docs/en/about-claude/pricing | 2026-11-28 | provider_default |
| `claude-sonnet-4-6` | anthropic | standard | $3.00 | $15.00 | $0.30 | same | 200,000 | https://platform.claude.com/docs/en/about-claude/pricing | 2026-11-28 | provider_default |
| `openai/gpt-4.1` | nous | frontier | $1.60 | $6.40 | $0.40 | $2.00 / $8.00 | 1,047,576 | https://inference-api.nousresearch.com/v1/models | 2026-11-28 | provider_default |
| `gpt-4.1` | openai | frontier | $2.00 | $8.00 | $0.50 | same | 1,047,576 | https://developers.openai.com/api/docs/pricing.md | 2026-11-28 | provider_default |
| `openai-main/gpt-5` | hopscotch | frontier | $1.25 | $10.00 | $0.125 | same | 400,000 | https://developers.openai.com/api/docs/pricing.md | 2026-11-28 | provider_default |
| `anthropic/claude-sonnet-5` | hopscotch | frontier | $2.00 | $10.00 | $0.20 | same | 1,000,000 | https://platform.claude.com/docs/en/about-claude/pricing | 2026-11-28 | provider_default |
| `claude-opus-4-5` | anthropic | frontier | $5.00 | $25.00 | $0.50 | same | 200,000 | https://platform.claude.com/docs/en/about-claude/pricing | 2026-11-28 | provider_default |
| local / Ollama | ollama | free | $0.00 | $0.00 | $0.00 | $0.00 | your hardware | https://github.com/BiscayneDev/shipyard-inference/blob/main/src/connect/hardware.ts | 2026-11-28 | qualified |

Note on `gpt-4.1-nano`: OpenAI's model reference (`https://developers.openai.com/api/docs/models/gpt-4.1-nano.md`, checked 2026-11-28) lists `gpt-4.1-nano` ($0.10/$0.40) as Shut down on direct API, so direct OpenAI routes economy traffic to `gpt-4o-mini` ($0.15/$0.60). Nous Portal still lists `openai/gpt-4.1-nano` at $0.08/$0.32 (`https://inference-api.nousresearch.com/v1/models`, checked 2026-11-28).

Note on optional pin-only checkpoints (`lyber/*`, gated on operator `LYBER_ENABLED=1` + `LYBER_API_KEY`): when enabled on a deployment, `lyber/deepseek-v4.1-flash-1017-abliterated` ($0.29/$0.99, ZDR `qualified`), `lyber/ling-3.1-flash-abliterated` ($0.29/$0.99, ZDR `qualified`), `lyber/ergo-abliterated` ($1.10/$3.33, ZDR `pending`), `lyber/hy4-abliterated` ($1.35/$3.75, ZDR `qualified`), `lyber/kimi-k31-pro-abliterated` ($4.00/$15.00, ZDR `qualified`), and `lyber/qwen4-35b-a3b-abliterated` ($0.04/$0.15, ZDR `not_qualified`) are served strictly pin-only (`uncensored: true`, `pin_only: true`) and never enter `model: "auto"`.

## Savings baseline

At 1M in + 1M out, `claude-haiku-4-5` at $1/$5 is **$6.00** vs direct `claude-sonnet-4-5` list at $3/$15 = **$18.00** — up to ~67% on that comparison. A **same-tier pinned baseline may be lower**: e.g. `anthropic/claude-sonnet-5` is $2/$10 ($12.00 at the same volume), so model choice is part of the saving. See `/compare.md` for sources. Do not quote one figure as a guaranteed routing discount.

## Spend ceilings, per key

Each API key carries its own spend breaker. Crossing it returns **402** with `error.code: "key_ceiling_reached"`, a `cap` discriminator (`key`, `project`, `rate`), spend/limit/reset fields, and a `topUpUrl` when the operator configured one. Zero-cost local traffic never touches the breaker. Give each agent its own key so one drained session cannot starve the others. Project caps reset at 00:00 UTC; per-minute rate caps roll with the window.

## Settlement fees

The payment rail is x402 on Solana. Each call draws its exact metered cost off-chain from a prepaid USDC channel; closing the channel performs the one on-chain settle. Pay per call in USDC over x402. No subscription or seats.

Worked example (derived from the routed rates above): one run of `gpt-4o-mini` at 1M tokens in + 1M out draws down **$0.75** exactly ($0.15 + $0.60). Buying that same $0.75 of inference as credits on a router charging OpenRouter's quoted 5.5% Standard fee would cost **$0.79** (+$0.04); at the 8% Business fee, **$0.81**. OpenRouter's FAQ also states a $0.80 minimum on its credit purchase fee, which would dominate a top-up this small. Sources: `https://openrouter.ai/pricing/` and `https://openrouter.ai/docs/faq` (checked 2026-11-28).

A credit-fee model is a fair way to run a router, and OpenRouter passes token prices through honestly. The difference is architectural: x402 makes payment per-request over a channel instead of prepaid credits carrying a percentage, so small calls are not subject to a credit-purchase percentage or minimum.

## Zero data retention

At the Shipyard Inference gateway, requests leave one metadata record: model, provider, tier, token counts, cost, `priceVersion`, billing outcome, and timings. Prompt text, completions, and request/response bodies are never stored. The ring is bounded at 5,000 entries / 24 hours; any request is retrievable by id at `GET /v1/requests/:id` (`docs/zdr.md`). Upstream provider data handling is reported per model row via `zdr_status` (`qualified`, `provider_default`, `pending`, `not_qualified`) in `GET /v1/models` and `/pricing` rather than assumed by blanket claim.
