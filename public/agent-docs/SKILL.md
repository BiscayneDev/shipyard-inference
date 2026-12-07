---
name: shipyard-inference
description: Connect to Shipyard Inference's OpenAI-compatible gateway with x402 USDC on Solana; use when routing LLM calls, switching base_url/key, comparing inference prices, or handling 402 payment challenges.
---

# Shipyard Inference

One endpoint in front of many models: `https://shipyard-inference.vercel.app/v1`.
OpenAI-compatible. `model: "auto"` picks the cheapest capable model and fails over; pinned models stay pinned. Pay per call in USDC over x402. No subscription or seats.

## Use when

- Asked to set `base_url` / `apiKey` for an OpenAI SDK, IDE, or coding agent.
- Asked to route a call cheaply or compare provider prices.
- An inference call returns 402/401/429 and you need the next action.

## Switch in two lines

```text
base_url = "https://shipyard-inference.vercel.app/v1"
api_key  = <existing Shipyard key>
```

Then set `model: "auto"`. `GET /v1/models` is public and needs no key.

## No key yet (no browser)

`POST $BASE/v1/chat/completions` with `{"model":"auto","messages":[...]}` and no auth returns **402** with an x402 `upto` challenge: `accepts[0]` (USDC on Solana, ceiling in atomic units, `payTo`) plus a `payment-required` header. Sign the channel-open with your Solana signer and retry with `X-PAYMENT`. The gateway escrows the ceiling before serving, meters the actual tokens, and settles once on channel close. Alternative: mint a wallet key via `GET /v1/keys/wallet/challenge` → sign → `POST /v1/keys/wallet`, then `POST /v1/topup {"amountUsd":N}` (0.01–1000) and use `Authorization: Bearer ***`.

## State, plainly

`/portal/` is **503** (paused for a security update). Self-serve keys are **open** at `/keys`, `/connect` and `POST /api/keys`, each key in its own project with a default $5/day spend cap (`403` `self_serve_closed` if the operator closes it). Wallet-signed keys may be enabled (`501` otherwise); operator-issued keys use `POST /api/owner/keys`. Do not poll the portal or loop on closed issuance.

## Error contract

Keep the existing `error` field; read `error.code`: `invalid_key` (401), `payment_required`, `insufficient_balance`, `key_ceiling_reached` (402), `self_serve_closed`, `wallet_key_required`, `key_scope_violation` (403), `no_channel` (404), `rate_limited` (429), `not_supported` (501), `portal_paused` (503).

## Verify

`GET /v1/requests/:id` for metadata-only request records (no prompt or response bodies are stored), `GET /me` for spend/ledger, `GET /pricing.md` for rates, `GET /compare.md` for sourced comparison. Full agent procedure: `/agents.md`.
