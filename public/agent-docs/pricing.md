# Pricing · Shipyard Inference

Pay per call in USDC over x402. No subscription or seats. Rates for routed models are listed below; pin a model and it stays pinned.

## Routed model rates (per 1M tokens)

Rates are the deployment's candidate configs, checked 2026-11-27. The live authority is `GET /v1/models` and `/pricing` on this deployment. Haiku 4.5 is $1/$5 under both ids; the curated alias carried a stale $0.80/$4 until it was corrected on 2026-11-27 against Anthropic's pricing page.

| Model | Tier | Input | Output | Context |
| --- | --- | ---: | ---: | ---: |
| `gpt-4.1-nano` | economy | $0.10 | $0.40 | 1,047,576 |
| `openai-main/gpt-4o-mini` | economy | $0.15 | $0.60 | 128k |
| `google-aistudio/gemini-3.1-flash-lite` | economy | $0.25 | $1.50 | 1,048,576 |
| `claude-haiku-4-5` (curated alias) | economy | $1.00 | $5.00 | 200k |
| `anthropic/claude-haiku-4-5-20251001` (provider-native id) | economy | $1.00 | $5.00 | 200k |
| `gpt-4.1-mini` | standard | $0.40 | $1.60 | 1,047,576 |
| `google-aistudio/gemini-3.5-flash-lite` | standard | $0.30 | $2.50 | 1,048,576 |
| `claude-sonnet-4-5` (baseline) | standard | $3.00 | $15.00 | 200k |
| `gpt-4.1` | frontier | $2.00 | $8.00 | 1,047,576 |
| `anthropic/claude-sonnet-5` | frontier | $2.00 | $10.00 | 1M |
| `openai-main/gpt-5` | frontier | $1.25 | $10.00 | 400k |
| local / Ollama | free | $0.00 | $0.00 | your hardware |

Source for the curated alias and baseline: `app.ts:127-129` (gateway candidate config). Source for pinned provider-native ids: `src/providers/hopscotch.ts:12-66`. Local models appear when configured on the deployment.

## Savings baseline

At 1M in + 1M out, `claude-haiku-4-5` at $1/$5 is **$6.00** vs direct `claude-sonnet-4-5` list at $3/$15 = **$18.00** — up to ~67% on that comparison. A **same-tier pinned baseline may be lower**: e.g. `anthropic/claude-sonnet-5` is $2/$10 ($12.00 at the same volume), so model choice is part of the saving. See `/compare.md` for sources. Do not quote one figure as a guaranteed routing discount.

## Spend ceilings, per key

Each API key carries its own spend breaker. Crossing it returns **402** with `error.code: "key_ceiling_reached"`, a `cap` discriminator (`key`, `project`, `rate`), spend/limit/reset fields, and a `topUpUrl` when the operator configured one. Zero-cost local traffic never touches the breaker. Give each agent its own key so one drained session cannot starve the others. Project caps reset at 00:00 UTC; per-minute rate caps roll with the window.

## Settlement fees

The payment rail is x402 on Solana. Each call draws its exact metered cost off-chain from a prepaid USDC channel; closing the channel performs the one on-chain settle. Pay per call in USDC over x402. No subscription or seats.

Worked example (derived from the routed rates above): one run of `gpt-4.1-nano` at 1M tokens in + 1M out draws down **$0.50** exactly ($0.10 + $0.40). Buying that same $0.50 of inference as credits on a router charging OpenRouter's quoted 5.5% Standard fee would cost **$0.53** (+$0.03); at the 8% Business fee, **$0.54**. OpenRouter's FAQ also states a $0.80 minimum on its credit purchase fee, which would dominate a top-up this small. Sources: `https://openrouter.ai/pricing/` and `https://openrouter.ai/docs/faq` (checked 2026-11-27).

A credit-fee model is a fair way to run a router, and OpenRouter passes token prices through honestly. The difference is architectural: x402 makes payment per-request over a channel instead of prepaid credits carrying a percentage, so small calls are not subject to a credit-purchase percentage or minimum.

## Zero data retention

Requests leave one metadata record: model, provider, tier, token counts, cost, billing outcome, and timings. Prompt text, completions, and request/response bodies are never stored. The ring is bounded at 5,000 entries / 24 hours; any request is retrievable by id at `GET /v1/requests/:id`. Contract is asserted in the gateway test suite (`docs/zdr.md`).
