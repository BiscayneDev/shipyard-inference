# Shipyard Inference — One API to keep your agents running

Use one API for multiple providers. Point an OpenAI client at `https://shipyard-inference.vercel.app/v1` with a Shipyard key. The gateway supports Chat Completions, Responses and Anthropic Messages.

## Routing and reliability

Use `model: "auto"` for cost-aware routing by capability. The router can fail over when a provider is unavailable. Use a known catalog ID to pin a model. For a second opinion, use `shipyard.exclude_families` with automatic routing. The public route preview at `/playground#route-preview` estimates a route without running a completion.

## Models and receipts

Check `GET /v1/models` for current IDs, model capabilities, rates and retention information. Check the receipt for usage and cost. Look up recent request metadata with `GET /v1/requests/:id`. Shipyard request logs exclude prompts, responses and tool arguments. Upstream retention policies vary by route.

## Choose a model

The examples at `/#start` use the current chat catalog. Select a model to update the Python, TypeScript and curl examples. In the Playground, preview automatic routing for free or compare up to three models with billed calls.

## Connect

Get a key at `/keys`. Self-serve keys start with a $5 daily project limit by default. See `/integrations` for setup guides and `/docs/quickstart.md` for SDK examples.

## Pricing

For wallet payments in USDC on Solana, x402 is metered by default. A channel can cover multiple requests before settlement. For an optional fixed-price MPP chat completion, send `Accept-Payment: solana/charge` on the initial and authenticated requests. Verify the current offer before paying. See `/openapi.json` and `/agents.md` for payment and authorization details.

More resources at `/pricing.md`, `/connect.md`, `/manifesto.md`, `/compare.md`, `/llms.txt` and `/SKILL.md`.
