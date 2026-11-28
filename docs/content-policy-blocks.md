# Non-Retryable Provider Policy & Content Blocks

Shipyard Inference NEVER retries, rewrites, or fails over across providers when an upstream provider refuses a request on content-policy, safety, or moderation grounds.

## 1. Classification & Structured Error Surface

When an upstream provider rejects a prompt or tool payload with a 4xx policy/safety refusal (`content_policy_violation`, `content_filter`, `moderation_blocked`, or safety/usage-policy 400/403 errors):

1. `isRetryable(err)` in `src/router/errors.ts` returns **`false`** (all non-429 4xx errors are non-retryable).
2. `isContentPolicyBlocked(err)` in `src/router/errors.ts` classifies the refusal and maps it to a deterministic structured code:
   - **OpenAI-compatible surface (`/v1/chat/completions`):** HTTP `400` (or upstream 4xx) with:
     ```json
     {
       "error": {
         "message": "<upstream explanation>",
         "type": "invalid_request_error",
         "code": "content_policy_blocked",
         "param": null
       }
     }
     ```
   - **Anthropic-compatible surface (`/v1/messages`):** HTTP `400` (or upstream 4xx) with:
     ```json
     {
       "type": "error",
       "error": {
         "type": "content_policy_blocked",
         "message": "<upstream explanation>"
       }
     }
     ```

## 2. Strict No-Failover / No-Shopping Invariant

- **Zero cross-provider retries:** The router halts immediately on the refusing candidate. It never forwards a policy-blocked prompt to a second provider ("provider shopping") and never mutates, chunks, or paraphrases user content to bypass an upstream filter.
- **Billing outcome:** As documented in [`docs/billing-outcomes.md`](./billing-outcomes.md), a pre-token 4xx refusal resolves to `provider_error` with **zero tokens emitted** (`billed: No` on wallet/channel drawdown).
- **Single-attempt controls:** Consistent with [`docs/decision-no-fallback.md`](./decision-no-fallback.md), non-retryable 4xx refusals terminate in one attempt regardless of whether `shipyard.no_fallback` is set.

## 3. Recommended Caller Behavior

Agents and applications receiving `error.code === "content_policy_blocked"` (or Anthropic `error.type === "content_policy_blocked"`) should:

1. **Treat the error as terminal for that payload** — do not blind-retry in a tight loop.
2. **Surface the refusal clearly to the end user or operator**, or narrow benign oversized/noisy tool outputs (for example, large minified blobs or raw binary/hex dumps that occasionally trip false-positive upstream classifiers) into smaller, clean context slices before starting a new turn.
