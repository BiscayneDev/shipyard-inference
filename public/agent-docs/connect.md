# Connect · Shipyard Inference

Point any OpenAI-compatible client at one URL. Use `model: "auto"` for cost-aware routing; pin a model and it stays pinned. Pay per call in USDC over x402. No subscription or seats.

Base URL: `https://shipyard-inference.vercel.app/v1`. See `/docs/quickstart.md` for OpenAI SDK, curl, Claude Code, Cursor, and Continue config.

## Current state — read first

- `/portal/` returns **503** (chat portal paused for a security update). Do not poll it.
- Self-serve key creation is **open**: `POST /api/keys` (or `/keys`, `/connect`) mints a key in its own project with a default $5/day spend cap. If the operator closes it, new keys get `403`. Otherwise ask the operator for an owner-issued key (`POST /api/owner/keys`, see `/owner/keys`) or mint one with a wallet signature (`GET /v1/keys/wallet/challenge` → sign → `POST /v1/keys/wallet`; `501` when disabled). No browser is required for the wallet path.
- Keyless calls are supported: an unauthenticated inference request returns a 402 x402 `upto` challenge you can settle with a Solana signer. Full procedure: `/agents.md`.

## Two paths

**Keyless x402 channel.** POST `/v1/chat/completions` with `model: "auto"` and no auth. Read the 402 body's `accepts[0]` and the `payment-required` header. Sign the channel-open transaction, retry with `X-PAYMENT`, and the gateway escrows the ceiling before serving. Actual token cost is metered off-chain and the session settles on channel close (`POST /v1/channels/close`). No account, no browser.

**Wallet-bound key + balance.** Get a nonce and message for your pubkey from `GET /v1/keys/wallet/challenge?pubkey=...`, sign it with that key, POST to `/v1/keys/wallet`, then POST `/v1/topup` with `{"amountUsd":5}` (limits 0.01–1000) and settle the returned challenge with `X-PAYMENT`. Use the key as `Authorization: Bearer ***` on inference calls. Each key has a spend ceiling; crossing it returns 402 with `error.code: "key_ceiling_reached"` and a top-up URL when configured.

Need USDC? Buy it at https://buy.moonpay.com — MoonPay is a third-party fiat on-ramp (KYC, fees, and availability are theirs; we do not operate or endorse it).

## What you get

- One OpenAI-compatible endpoint for Anthropic, OpenAI, OpenRouter, Nous/Hermes, and local Ollama models. `GET /v1/models` is public and read-only.
- Failover with an `x-shipyard-*` receipt on responses.
- Per-key spend ceilings so a runaway agent cannot drain the balance.
- Zero data retention: request metadata only, 5,000-entry / 24-hour ring, retrievable by id at `GET /v1/requests/:id`.
- Per-call pricing and settlement math: `/pricing.md`. Provider comparison with sources: `/compare.md`.

Errors keep the existing `error` field and add `error.code`; the full table is in `/agents.md#error-contract`.
