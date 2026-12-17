# Inference payment compatibility

Clients can check `/openapi.json` for an exact Solana USDC charge on POST
`/v1/chat/completions`, `/v1/messages` and `/v1/responses`.
The current HTTP 402 response determines the offer. Only an explicit caller
decision can authorize a charge. Looking up a price requires no wallet.

## Hosted configuration

The existing exact x402 configuration supplies the price, network and treasury.
MPP is optional. It requires a stable server-only `SHIPYARD_MPP_SECRET_KEY`
(or `MPP_SECRET_KEY`, which takes precedence) of at least 32 bytes across replicas.
Use a dedicated high-entropy secret. The hosted app also requires the existing
Supabase connection and atomic `shipyard_oauth_once` store. Verify the table
and write permissions before enabling. If claims fail, payments fail closed.
Leave both MPP secret variables unset to disable MPP. Metered x402 channels,
top-ups and API keys have their own flows.

## One request

1. Read the Payment challenge in `WWW-Authenticate` or the x402 offer in
   `payment-required`. Offers use atomic units with six decimals.
2. Verify the service, route, recipient, asset, network, amount and expiry.
   Send exactly one credential. MPP accepts a Solana charge transaction
   via `Authorization: Payment …` or `Payment-Authorization: Payment …`.
   x402 accepts `X-PAYMENT` or `PAYMENT-SIGNATURE`. Do not combine proofs.
3. The gateway checks the MPP challenge authenticator, expiry, realm, route
   and terms before using the existing exact transaction verifier. The
   authenticator covers the route and offer. It does not bind the prompt.
   The hosted verifier claims the signed bytes across both protocols before
   submission. Standalone hosts need an atomic shared consumeOnce callback
   for multi-instance use.
4. Read `Payment-Receipt` for MPP and the x402 response headers for settlement.
   A payment receipt confirms payment only. If inference fails after payment,
   a proof was already claimed, or confirmation is uncertain, reconcile the
   transaction before retrying. Never automatically sign a replacement.

This adapter supports transaction payloads. It does not translate prepaid
signatures, EVM transfers, session vouchers or metered channels into MPP charges.

## Offline checks

From the repository root, with Node 22.18+ and project dependencies installed:

```sh
probe=$(mktemp -d)
npm install --prefix "$probe" --ignore-scripts mppx@0.23.5 @solana/mpp@0.7.0
export MPP_PROBE_NODE_MODULES="$probe/node_modules"
npm run build && npm run build:web
node --import tsx --test test/mpp-dual-stack.test.ts
node scripts/verify-mpp-interop.mjs
```

These tests exercise SDK codecs, synthetic provider and RPC responses, and
the hosted entrypoint under separate configurations. They use no live funds.
