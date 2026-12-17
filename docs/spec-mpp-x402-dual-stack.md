# Inference payment compatibility

Clients can check `/openapi.json` for an exact Solana USDC charge on POST
`/v1/chat/completions`, `/v1/messages` and `/v1/responses`.
The current HTTP 402 response determines the offer. Only an explicit caller
decision can authorize a charge. Looking up a price requires no wallet.

## Hosted configuration

The advertised gateway is https://shipyard-inference.vercel.app. Query the deployed
`/openapi.json` and verify the actual 402 at that same origin. An advertised
offer does not verify database permissions, wallet authority or treasury ownership.

Keep the existing treasury, network, cluster RPC, six-decimal USDC mint and x402
configuration unchanged. Set a dedicated high-entropy server-only
`SHIPYARD_MPP_SECRET_KEY` of at least 32 bytes, consistent across replicas.
`MPP_SECRET_KEY` takes precedence if both exist. The default realm is the
request hostname. If using `MPP_REALM`, pin the intended hostname.

For a metered `SHIPYARD_X402_SCHEME=upto` service, keep the existing per-token
price, operator key and ceiling. Set `SHIPYARD_MPP_PRICE_USDC` separately to
the authorized flat price in whole USDC, positive with at most six decimals.
It never inherits the channel ceiling. Check the economics of the allowed
model mix before selecting this price. A client must send
`Accept-Payment: solana/charge` on both the challenge request and signed retry.
The selected response carries only the MPP challenge. Without this header,
ordinary x402 clients still receive metered offers. Exact x402 deployments
retain their existing dual offer at the x402 price.

Hosted MPP requires `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`. Verify
`scripts/shipyard-gateway-tables.sql` provisioned `shipyard_oauth_once` with
a primary key on `k` and bigint `expires_at`. Verify the service can insert a
new synthetic claim once and receives an empty array on duplicate across
replicas. Keep all replicas on a single database. Ensure maintenance preserves
claims until expiry. Store errors fail closed before submitting the transfer.
Disable the metered offer by removing its separate price. To fully disable MPP,
unset both secret variables. Allow for five minutes of discovery caching.

Use a Solana wallet with scoped authorization. The Paybox card-token provider
cannot pay an on-chain charge. The existing Inference SDK `payboxSigner`
and `createSolanaPayProvider` support x402. Their session vouchers are a
separate protocol. The MPP path expects a signed transaction encoded in a
Solana charge credential. No live wallet or production transfer is verified.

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
