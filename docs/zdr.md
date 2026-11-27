# Zero-data-retention request logs

Shipyard Inference keeps enough metadata to bill a request and answer "what
happened to request X" — and nothing else. This is the statement behind the
ZDR claim on the [pricing page](../app.ts); it is enforced by construction, not
by policy, and the enforcement is tested (see below).

## What is retained

Each routed request keeps a single record with exactly these fields:

| Field | Meaning |
| --- | --- |
| `id` | The request id (`chatcmpl-…`), echoed in the OpenAI response body and the `x_shipyard` receipt |
| `createdAt` | When the request was served |
| `model` | The model that answered (after routing) |
| `provider` | Which upstream candidate served it |
| `tier` | The quality tier `model: auto` routed it to |
| `tokens` | Input and output token counts as reported by the upstream |
| `costUsd` | Actual billed cost of the request |
| `billed` | `false` when the call ran on the caller's own upstream key (BYOK) |
| `outcome` | Terminal billing outcome (`completed`, `client_aborted`, … — see `docs/billing-outcomes.md`) |
| `ttftMs` | Milliseconds from request start to the first streamed token (`null` when nothing was streamed) |
| `durationMs` | Request start to end of stream |

Every request record lives in a bounded ring: **5,000 entries / 24 hours**,
whichever evicts first. Anything older is dropped on touch; an evicted lookup
answers 404, never a stale 200.

## What is never retained

The prompt text, the completion text, tool-call arguments, and full request or
response bodies are **not stored anywhere** — not in the lookup ring, not in
telemetry, not in the console feed. Only a key's owner (or an operator token)
can retrieve a record, and only the fields above are exposed.

## The guarantee is tested, not promised

`test/request-lookup.test.ts` streams a chat whose body contains a distinctive
needle string, then asserts the retained record exists **and that the needle
never appears in the stored record** or in the lookup response — the ZDR
contract in executable form. The response projection (`toLookupResponse`) also
strips any field outside the allow-list, so the HTTP surface can't leak even if
a record ever grew an extra field.

## Looking up a request

```
curl -H "Authorization: Bearer $SHIPYARD_API_KEY" \
  https://<gateway>/v1/requests/chatcmpl-…
```

A key sees only its own requests; an operator token may look up any request in
the ring. Cross-owner lookups answer 404.
