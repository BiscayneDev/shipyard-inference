# Quickstart · switch in two lines

Base URL: `https://shipyard-inference.vercel.app/v1`. Key: an existing Shipyard API key. That is the whole switch. Then use `model: "auto"` to let the gateway pick the cheapest capable model.

Self-serve key creation is **open**: get a key at `/keys` or `POST /api/keys`; each new key starts with a $5/day spend cap. If the operator closes it, new keys get `403`; existing keys keep working. Other ways to get a key: an owner-issued one (`POST /api/owner/keys`, see `/owner/keys`) or mint one with your Solana wallet key signature (`GET /v1/keys/wallet/challenge` → sign → `POST /v1/keys/wallet`; `501` when disabled). No key and no browser? An unauthenticated call returns an x402 `upto` USDC-on-Solana challenge — follow `/agents.md`.

## OpenAI SDK (TypeScript)

```ts
import OpenAI from 'openai'
const client = new OpenAI({
  baseURL: 'https://shipyard-inference.vercel.app/v1', // line 1
  apiKey: process.env.SHIPYARD_API_KEY!,               // line 2
})
const res = await client.chat.completions.create({
  model: 'auto',
  messages: [{ role: 'user', content: 'hello from my agent' }],
})
console.log(res.choices[0].message.content)
```

Python is the same two arguments: `OpenAI(base_url='https://shipyard-inference.vercel.app/v1', api_key=os.environ['SHIPYARD_API_KEY'])`.

## curl

```bash
export BASE=https://shipyard-inference.vercel.app/v1
export KEY='<your existing key>'
curl -fsS $BASE/chat/completions \
  -H "authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"model":"auto","messages":[{"role":"user","content":"hi"}]}'
```

Omit the `authorization` header if you are using the x402 challenge path; see `/agents.md`.

## Claude Code

Set two environment variables before launching:

```bash
export ANTHROPIC_BASE_URL=https://shipyard-inference.vercel.app
export ANTHROPIC_API_KEY='<your existing key>'
```

Claude Code appends `/v1/messages`, which the gateway implements. Where the client exposes a model selector, choose `auto` (or set the equivalent config key) to enable routing; a pinned model stays pinned.

## Cursor

Settings → Models → add an OpenAI-compatible provider:

```text
Override OpenAI Base URL: https://shipyard-inference.vercel.app/v1
OpenAI API Key:           <your existing key>
Model:                    auto
```

## Continue

In `~/.continue/config.yaml`:

```yaml
providers:
  - provider: openai
    apiBase: https://shipyard-inference.vercel.app/v1
    apiKey: <your existing key>
    model: auto
```

## Verify

`GET /v1/models` is public and returns the routable model ids. After a call, `GET /v1/requests/:id` shows metadata only (no prompt or response bodies are stored) and `GET /me` shows spend and ledger. Errors carry `error.code` — see `/agents.md#error-contract`.
