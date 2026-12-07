# Chat portal — Shipyard in an agentic interface

A Claude-style chat UI that runs **in front of the Shipyard `Router`**. Connect a
wallet, pick a model (or let Shipyard route to the cheapest capable one), and chat
with streaming replies — every answer shows exactly what it **cost**, what the same
prompt would have **cost direct** (the baseline), and what you **saved**.

Crucially, **there is no provider API key here.** Inference is paid *through*
Shipyard from a wallet — per-request x402/Paybox USDC or an OpenAI-compatible
gateway you point at — and a keyless **demo** mock lets you explore the UX
offline. This is the reference front-end for the gateway: how a product (like
[Dock](https://github.com/BiscayneDev/dock)) lets end users reach frontier models
through their own wallet, **cheaper than going direct**, with provable savings.

```
browser ──/api/chat (SSE)──▶ portal server ──▶ Router (costOptimized, baseline)
   ▲                              │                 └─ wallet-funded provider
   └────── cost / saved ──────────┘                    (demo · paybox · gateway)
        meter → settle (wallet)
```

The browser never holds a key, and neither does the server: payment rides under
the provider (x402-on-Solana, or a gateway you configure). The Router is where
per-request cost and savings are measured (`request_completed` → `actualCostUsd` /
`baselineCostUsd` / `savedUsd`).

## Run it

From the repo root — **no keys required**, it boots in demo mode:

```bash
npm run build                         # the portal imports the built SDK from ./dist
node examples/chat-portal/server.mjs
# → http://localhost:8788
```

Demo mode uses a built-in mock model (bills nothing) so you can explore the whole
UX offline. Point it at real wallet-funded inference by setting one of the modes
below — the model picker, pricing, and savings all switch automatically.

## Inference modes (auto-detected)

The server picks a mode at boot from the environment, in this priority order.
Every mode routes through the Shipyard `Router`, so cost-routing, caching, and
savings work the same regardless of how inference is paid for. **Real inference
is always wallet-funded — there is no provider-API-key path.**

Inference (how a reply is *produced*) and settlement (how it's *paid for*) are
separate. You do **not** need an x402 inference endpoint for real billing — that's
only the optional pay-per-request mode below.

**Inference mode** | Trigger | What runs the model
:-- | :-- | :--
**paybox x402** (advanced) | `SHIPYARD_X402_URL` + `PAYBOX_CREDENTIAL_ID` | Pays the model *per request* over x402 from a Paybox wallet. Needs a true x402 inference endpoint.
**gateway** | `PORTAL_INFER_BASE_URL` + `PORTAL_INFER_MODELS` | Any OpenAI-compatible inference backend, paired with per-message x402 `upto` billing from a connected browser wallet.
**demo** (default) | _no env_ | Built-in mock model. Nothing is billed.

**Settlement** layers on *any* inference mode: set `SHIPYARD_TREASURY_WALLET` +
`PAYBOX_CREDENTIAL_ID` and every `/api/settle` runs a real on-chain `payboxSettle()`
(metered USDC → treasury). Without a treasury it's simulated, so the demo stays runnable.

### Wallets

- **Paybox** — connect via OAuth; the wallet can pay per request over x402 and sign
  on-chain settlements. A stored agent signing key enables hands-off in-process
  signing; without one, the Paybox app asks for approval.
- **Bring your own wallet (Phantom)** — the browser hands the server its real
  on-chain address and binds it to the session. Non-custodial wallets also sign the
  per-message x402 `upto` payment channel in-browser, so the key never leaves the
  wallet. MetaMask is EVM, so it's declined on this Solana rail.

### Go live: x402 per-request inference + settlement

```bash
# 1. Authenticate Paybox (once). The scoped `pbxk1` signing key enables hands-off,
#    in-process signing (autonomous grant) — no per-settlement passkey tap.
paybox login                                  # or: export PAYBOX_API_KEY=... PAYBOX_SIGNING_KEY=pbxk1...

# 2. A true x402 inference endpoint that speaks the OpenAI or Anthropic API:
export SHIPYARD_X402_URL=https://your-x402-inference-endpoint
export SHIPYARD_X402_FAMILY=openai            # or anthropic
export PAYBOX_CREDENTIAL_ID=<wallet-credential-id>

# 3. Real settlement — metered USDC → your treasury, on-chain:
export SHIPYARD_TREASURY_WALLET=<solana-treasury-address>
export SHIPYARD_SETTLE_NETWORK=devnet         # rehearse on devnet first (test USDC)
export SHIPYARD_SETTLE_USDC_MINT=<mint>       # e.g. Nebula devUSDC on devnet
# export SHIPYARD_SETTLE_RPC_URL=https://...  # optional custom RPC

node examples/chat-portal/server.mjs
# boot log:  inference: paybox (production)
#            settle:    REAL · <payer> → <treasury> (devnet)
```

A settle failure leaves the spend pending and retries next turn (never double-charges).
**Prove it on devnet before mainnet** — the on-chain path spends real USDC.

> **Buoy?** [Buoy](https://openshipyard.xyz/buoy) wraps *your own* API behind x402 to
> *sell* it on the marketplace — it's the provider side. It's only useful here to
> *create* an x402 endpoint for the pay-per-request mode.

The active mode shows as a badge in the top bar (amber **demo** vs. green
**paybox · live**), so it's always clear when real inference is on.

## What to try

1. **Auto routing** — leave the picker on *Auto — cheapest capable* and send a
   prompt. The reply chip shows the economy model ran and a green **saved** chip
   versus the standard-tier baseline.
2. **Pin a model** — open the picker: each model shows its live **price**
   (`$in · $out / Mtok`), a tier badge, and a **savings-vs-baseline** preview, so
   you can see the cheaper option before you pick it. Pin one to force it.
3. **Connect a wallet** — use *Connect Paybox* (Shipyard's USDC smart account)
   or bring an existing wallet (*Phantom* / *MetaMask*). Each turn meters `chargedUsd`
   (= `min(actual × (1 + margin), baseline)`) as **pending**, then settles it from
   the balance; the **session savings** card accumulates total spent / saved / %.
4. **Read the receipt** — every settled turn appends a **`settled $… · <tx> ↗`**
   chip linking to the Solana explorer, with the settlement latency in ms. In
   **x402** mode that's the real on-chain signature; in demo mode it's a
   realistic stand-in.
5. **Top up** — use *Top up* in the wallet card to credit the demo balance, or pay
   per message from a connected wallet when `upto` billing is enabled.
6. **Rich replies** — answers render as markdown: headings, lists, links, and
   syntax-styled **code blocks** with a per-block copy button. Each reply also has
   **Copy** and **Regenerate** actions.

## Configuration

| Env var | Default | Purpose |
| --- | --- | --- |
| `SHIPYARD_X402_URL` | — | A true x402 inference endpoint (with `PAYBOX_CREDENTIAL_ID`). |
| `PAYBOX_CREDENTIAL_ID` | — | Paybox wallet that pays per-request x402 USDC. |
| `SHIPYARD_X402_FAMILY` | `openai` | API surface of the x402 endpoint (`openai`/`anthropic`). |
| `PORTAL_INFER_BASE_URL` | — | OpenAI-compatible inference backend for the gateway mode. |
| `PORTAL_INFER_MODELS` | `[]` | JSON model catalog for the gateway mode (enables it when non-empty). |
| `SHIPYARD_SETTLE_NETWORK` | `devnet` | Solana cluster for x402 payment. |
| `PORT` | `8788` | HTTP port. |
| `PORTAL_BASELINE_MODEL` | mode's standard model | Model the savings baseline is priced against. |
| `PORTAL_MARGIN_PCT` | `0` | Optional operator margin percentage added to actual cost when charging (still capped at baseline). |
| `PORTAL_DEMO_BALANCE_USD` | `5` | Starting wallet balance shown in the UI. |

## Meter-then-settle

Spend accrues as `pendingUsd` per turn, then `POST /api/settle` moves it to
settled and decrements the wallet — the same shape Shipyard uses for real billing.
In **x402** mode inference is paid per request on-chain and `/api/settle` is where
[`payboxSettle()`](../../src/payment/settle.ts) settles `pendingUsd` to a treasury.
Demo mode simulates it in memory so the portal stays fully runnable without any wallet.
