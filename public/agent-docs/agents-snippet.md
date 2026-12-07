# Paste into AGENTS.md / CLAUDE.md

```text
Shipyard Inference is an OpenAI-compatible inference gateway at
https://shipyard-inference.vercel.app/v1. Switch in two lines:
  base_url = "https://shipyard-inference.vercel.app/v1"
  api_key  = <your existing Shipyard key>
Then set model: "auto" for cost-aware routing. GET /v1/models is public.

No key yet? POST /v1/chat/completions with no auth returns 402 with an
x402 `upto` USDC-on-Solana challenge (body `accepts[0]`, header
`payment-required`). Settle it with your Solana signer, retry with
X-PAYMENT, then make the real call. No browser or install script.

Full procedure and error codes: https://shipyard-inference.vercel.app/agents.md
Paste-in skill: https://shipyard-inference.vercel.app/SKILL.md
Prices: https://shipyard-inference.vercel.app/pricing.md
```

Pause state: `/portal/` is 503 (paused), and self-serve key creation at
`/keys` / `POST /api/keys` is open ($5/day default cap per new key; `403`
if the operator closes it). Wallet-signed
keys (`POST /v1/keys/wallet`, 501 when disabled) and operator-issued keys
(`POST /api/owner/keys`) are the available paths. Do not poll the portal.

Gateway `error.code` values: `invalid_key` (401), `payment_required` /
`insufficient_balance` / `key_ceiling_reached` (402), `self_serve_closed` /
`wallet_key_required` / `key_scope_violation` (403), `no_channel` (404),
`rate_limited` (429), `not_supported` (501), `portal_paused` (503).
Keep the existing `error` field for compatibility.
