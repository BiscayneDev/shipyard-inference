# Shipyard Inference — the inference layer your agents pay for themselves

One endpoint in front of every model — routed to the cheapest capable provider, failed over when one blinks, metered per call against a funded payment channel. Pay per call in USDC over x402. No subscription or seats.

Base URL: `https://shipyard-inference.vercel.app`. Gateway: `/v1` (OpenAI-compatible). `GET /v1/models` is public.

## Route

The cheapest capable model, every call. Auto-tiering per request, circuit breakers per provider, a failover receipt on every response. Request `model: "auto"` and the gateway tiers, costs, and fails over for you; a pinned model stays pinned. Local Ollama traffic runs free.

## Reliability

When a provider blinks, you don't. Circuit breakers, health tracking, and automatic failover to the next rung, with the full receipt on every response.

## Models

Anthropic, OpenAI, OpenRouter, Nous/Hermes, and local models behind one OpenAI-compatible interface. Your own model and keys stay yours — routing is opt-in.

## Connect

Change one URL and one key. `base_url = "https://shipyard-inference.vercel.app/v1"`, `api_key = <your existing key>`, `model: "auto"`. Self-serve key creation is currently closed and `/portal/` is 503; existing keys work, and wallet-signed or operator-issued keys are the available paths. Agents should read `/agents.md` for the full x402 funding procedure.

## Pricing

Fund a channel once in USDC; every call draws down off-chain at the routed list price, and closing the channel settles the session in one on-chain transaction. Pay per call in USDC over x402. No subscription or seats. Per-key spend ceilings keep a runaway agent contained.

Markdown twins: `/index.md`, `/pricing.md`, `/connect.md`, `/manifesto.md`, `/compare.md`, `/docs/quickstart.md`. Machine-readable discovery: `/llms.txt`, `/agents.md`, `/SKILL.md`, `/openapi.json`.
