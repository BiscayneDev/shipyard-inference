# Shipyard Inference — agent connection procedure

Audience: a coding agent with a Solana wallet it controls (or an existing Shipyard key) and no human in the loop. No browser, install script, or signup is required.

Base URL: `https://shipyard-inference.vercel.app` (set `BASE` to your deployment URL).
Gateway: `$BASE/v1` — OpenAI-compatible, plus the Anthropic Messages shape at `$BASE/v1/messages`.

## Current pause state (so you do not loop)

- `/portal/` returns **503** — the chat portal is paused for a security update. Do not poll it.
- Self-serve key creation is **open**: `/keys`, `/connect` and `POST /api/keys` mint a key in its own project with a default $5/day spend cap (over the cap: `402`, `code: project_daily_cap`). If the operator closes it, new keys get `403`, `code: self_serve_closed`; existing keys keep working.
- Key options that do work: **wallet-signed issuance** (`GET /v1/keys/wallet/challenge` → sign → `POST /v1/keys/wallet`; `501` if this deployment disables it), or an **operator-issued key** (`POST /api/owner/keys` with an operator token and a configured project cap — see `/owner/keys` and `OWNER_KEYS.md`).
- Keyless inference works too: the gateway answers an unauthenticated inference call with an x402 `upto` challenge you can settle directly.
- All funding is USDC on Solana through x402. There is no invoice, subscription, or separate signup step.

## The idempotent procedure

Every step is safe to repeat. Re-running returns a fresh challenge (new blockhash/nonce) rather than a stale one; wallet key nonces are one-shot, so keep the key you minted.

### 0. Discover (public, no key)

```bash
export BASE=https://shipyard-inference.vercel.app
curl -fsS $BASE/v1/models            # 200, {"object":"list","data":[...]} — routable model ids
curl -fsS $BASE/llms.txt             # index of every page and job-to-path map
curl -fsS $BASE/openapi.json         # machine-readable HTTP surface
```

`GET /v1/models` is deliberately public (read-only). If it 401s, you are at the wrong host or behind an operator proxy — check the base URL before continuing.

### 1. Probe an inference call and read the 402 challenge

```bash
curl -i $BASE/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"ping"}]}'
```

Unauthenticated, you should get **402** with:

- `payment-required` header (base64-encoded x402 v2 requirement set) and `x-402-challenge: solana-usdc-upto`
- a JSON body `{ "accepts": [ ... ], "code": "payment_required", "error": { ... } }`

`accepts[0]` is a standard x402 requirement: `scheme: "upto"`, the ceiling in `amount` (atomic USDC, 6 decimals), `asset` (USDC mint), `payTo` (treasury), and `network` (Solana CAIP-2). Use it as-is with any x402 Solana client. Do not hardcode amounts — the challenge is the source of truth.

### 2. Fund a channel (no browser)

Two supported paths. Pick one; both end in a 200 inference call.

**A. Keyless `upto` channel (fewest moving parts).** Open the payment channel from the challenge: sign the channel-open transaction with your Solana signer, then retry the same request with the signed payload in the `X-PAYMENT` header (or `PAYMENT-SIGNATURE`; both are accepted). The gateway verifies, escrows the ceiling on-chain **before** the model runs, then meters the actual token cost off-chain and returns the settlement receipt in `x-payment-response` (or the final SSE trailer when streaming). One on-chain settle covers the whole session; frequent small calls do not each pay chain fees. `POST /v1/channels/close` (key-authed) closes the channel and settles the accumulated draw in one transaction.

**B. Wallet-bound key + credit balance.** Useful when you want one key for many tools:

```bash
# 1) get a fresh challenge for your pubkey
curl -fsS "$BASE/v1/keys/wallet/challenge?pubkey=$PUBKEY"
# → { pubkey, nonce, message }

# 2) sign `message` with that pubkey's Ed25519 key (base58 signature)
curl -fsS $BASE/v1/keys/wallet -H 'content-type: application/json' \
  -d '{"pubkey":"'$PUBKEY'","nonce":"'$NONCE'","signature":"'$SIG'"}'
# → { key, keyId, wallet }   (501 when wallet issuance is disabled)

# 3) request a top-up challenge, then settle it with X-PAYMENT
curl -i $BASE/v1/topup -H "authorization: Bearer ***" \
  -H 'content-type: application/json' -d '{"amountUsd":5}'
# → 402 with an x402 challenge; retry with the signed payment header
# → 200 { balanceUsd, creditedUsd, wallet, channel? }
```

`amountUsd` must be between **0.01** and **1000**. A failed on-chain verification returns another 402 with the error; nothing is credited. The key's own per-key spend ceiling still applies — see `/pricing.md`.

Need USDC? Buy it at https://buy.moonpay.com — MoonPay is a third-party fiat on-ramp (KYC, fees, and availability are theirs; we do not operate or endorse it).

### 3. First `model: auto` call

```bash
curl -fsS $BASE/v1/chat/completions \
  -H 'content-type: application/json' \
  -H "authorization: Bearer ***" \
  -d '{"model":"auto","messages":[{"role":"user","content":"hello from my agent"}]}'
```

Omit the `authorization` header on the keyless path and include the signed `X-PAYMENT` instead. `model: "auto"` lets the gateway tier down to the cheapest capable model and fail over; a pinned model stays pinned. `x-shipyard-*` response headers carry the routing/failover receipt.

### 4. Verify

- `GET /v1/requests/:id` — metadata for the returned completion id (model, provider, tier, tokens, cost, billing outcome, timings). Zero data retention: prompt text and response bodies are **never** stored; the ring is 5,000 entries / 24 hours.
- `GET /me` (key-authed) — account usage, spend, savings, ledger, and active channel.
- `GET /dashboard/` — human-readable live view, not required by agents.

If the call returned 402/429/401, read `error.code` below; do not retry blindly in a tight loop.

## Error contract

Every gateway error keeps the existing `error` field for compatibility and adds a machine-readable `error.code` (plus a top-level `code` on x402 challenges). Standard shape:

```json
{ "error": { "message": "...", "type": "...", "code": "invalid_key", "param": null } }
```

| HTTP | `error.code` | Meaning | Next action |
| --- | --- | --- | --- |
| 401 | `invalid_key` | Missing, revoked, or invalid API key on key-only routes (`/me`, `/v1/topup` without x402, `/api/*`, channel close) | Mint a wallet key or ask the operator; do not retry the same key |
| 402 | `payment_required` | x402 challenge attached (`accepts`, `payment-required` header). On inference, an invalid/absent key also lands here when x402 is enabled | Parse `accepts[0]`, settle, retry once with `X-PAYMENT` |
| 402 | `insufficient_balance` | Wallet-bound key's credit balance exhausted | `POST /v1/topup` with that key and settle the challenge |
| 402 | `key_ceiling_reached` | Per-key, project-daily, or per-minute spend ceiling hit (`cap` field says which; `topUpUrl` when configured) | Wait for `resetsAt`, or fund/top up; zero-cost local traffic never trips it |
| 402 | `project_daily_cap` | Project daily cap (project-caps body) | Same as above; resets 00:00 UTC |
| 403 | `self_serve_closed` | Self-serve issuance closed by the operator | Use a wallet key or an operator-issued key |
| 403 | `wallet_key_required` | Top-up attempted with a key that has no wallet bound | Mint a wallet key first |
| 403 | `key_scope_violation` | Key's provider/model allow-list excludes the request | Change the request or ask for a wider key |
| 404 | `no_channel` | `POST /v1/channels/close` with no open channel | Nothing to close |
| 429 | `rate_limited` | Route-preview rate limit for this key | Back off and retry later |
| 501 | `not_supported` | Route unavailable on this deployment | Stop; do not retry |
| 503 | `portal_paused` | `/portal/` is paused | Stop; do not poll |

Compatibility note: the `error.type` field still reports OpenAI-style values such as `authentication_error` and `spend_ceiling_exceeded`; read `error.code` for the stable discriminator. `project_daily_cap` is emitted by the project-cap gate and behaves like `key_ceiling_reached` with `cap: project`.

## Prices, claims, and sources

- Pay per call in USDC over x402. No subscription or seats.
- At 1M in + 1M out, `claude-haiku-4-5` at $1/$5 is $6.00 vs direct `claude-sonnet-4-5` list at $3/$15 = $18.00 — up to ~67% on that comparison; model choice is part of the saving. A same-tier pinned baseline can be lower; see `/compare.md` before repeating any figure.
- Haiku 4.5 is published at $1/$5 per 1M under both direct/Hopscotch ids (`claude-haiku-4-5` and `anthropic/claude-haiku-4-5-20251001`, checked 2026-11-28 against Anthropic's pricing page). Nous Portal meters `anthropic/claude-haiku-4.5` at $0.80/$4.00 (~20% below list).
- Live rates for this deployment: `GET /v1/models` and `/pricing.md`.
