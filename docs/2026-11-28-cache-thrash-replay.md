# Cache-Thrash Replay & Opt-In Session Pinning (2026-11-28)

Reproducible 20-turn coding-agent replay (`node --import tsx scripts/cache-thrash-replay.mts`)
exercising `createGatewayApp({ autoTier: true })` with the single sourced catalog
(`HOPSCOTCH_MODELS`, `DIRECT_ANTHROPIC_MODELS`, `DIRECT_OPENAI_MODELS`) and per-model prefix KV caching.

## Summary Comparison

| Mode | Model switches | Prompt tokens | Cache-read tokens | Cached-token share | Total 20-turn cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default stateless `model: "auto"` | 4 | 156,017 | 122,951 | 78.81% | $0.049894 |
| Opt-in `x-shipyard-session` | 2 | 155,968 | 123,990 | 79.50% (+0.69 pp) | $0.050002 (0.22%) |

## Key Findings

- **Mid-session switching occurs under stateless `auto` (4 switches):**
  1. Turn 4 (`plan-3` → `tool-read-1`): tools attach, promoting `economy` (`hopscotch:openai-main/gpt-4o-mini`) → `standard` (`openai:gpt-4.1-mini`).
  2. Turn 6 (`chat-clarify-1`): brief clarification turn without `tools` while prompt < 1,500 tokens drops back to `economy` (`hopscotch:openai-main/gpt-4o-mini`) — cold-cache miss.
  3. Turn 7 (`tool-edit-1`): tools re-attach, jumping back to `standard` (`openai:gpt-4.1-mini`).
  4. Turn 17 (`deep-ctx-3`): accumulated prompt crosses ≥ 16,000 tokens, promoting `standard` → `frontier` (`hopscotch:openai-main/gpt-5`) — cold-cache miss on 16,741 tokens.
- **Opt-in session pinning (`x-shipyard-session`) cuts switches from 4 to 2**, eliminates the Turn 6–7 downward/upward oscillation via tier hysteresis, preserves cache-read continuity (+0.69 percentage points cached-token share), and records explicit `x-shipyard-model-change-reason: tier_escalation` receipts on genuine escalations.

## 1. Baseline: Default Stateless `model: "auto"`

| Turn | Phase | Tools | Prompt tok | Tier | Provider / Model | Cache read tok | Cached % | Cost ($) | Switch |
| ---: | --- | :---: | ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | plan-1 | no | 106 | economy | `hopscotch:openai-main/gpt-4o-mini` | 0 | 0.0% | $0.000100 | — |
| 2 | plan-2 | no | 136 | economy | `hopscotch:openai-main/gpt-4o-mini` | 136 | 100.0% | $0.000094 | — |
| 3 | plan-3 | no | 167 | economy | `hopscotch:openai-main/gpt-4o-mini` | 167 | 100.0% | $0.000097 | — |
| 4 | tool-read-1 | yes | 947 | standard | `openai:gpt-4.1-mini` | 0 | 0.0% | $0.000603 | ← `hopscotch:openai-main/gpt-4o-mini` |
| 5 | tool-read-2 | yes | 1,594 | standard | `openai:gpt-4.1-mini` | 1,087 | 68.2% | $0.000536 | — |
| 6 | chat-clarify-1 | no | 1,491 | economy | `hopscotch:openai-main/gpt-4o-mini` | 307 | 20.6% | $0.000285 | ← `openai:gpt-4.1-mini` |
| 7 | tool-edit-1 | yes | 2,725 | standard | `openai:gpt-4.1-mini` | 1,734 | 63.6% | $0.000794 | ← `hopscotch:openai-main/gpt-4o-mini` |
| 8 | tool-read-3 | yes | 4,120 | standard | `openai:gpt-4.1-mini` | 2,865 | 69.5% | $0.001013 | — |
| 9 | status-check | no | 4,016 | standard | `openai:gpt-4.1-mini` | 4,016 | 100.0% | $0.000626 | — |
| 10 | tool-edit-2 | yes | 5,549 | standard | `openai:gpt-4.1-mini` | 4,156 | 74.9% | $0.001197 | — |
| 11 | tool-read-4 | yes | 7,048 | standard | `openai:gpt-4.1-mini` | 5,689 | 80.7% | $0.001337 | — |
| 12 | tool-edit-3 | yes | 8,543 | standard | `openai:gpt-4.1-mini` | 7,188 | 84.1% | $0.001485 | — |
| 13 | tool-read-5 | yes | 10,141 | standard | `openai:gpt-4.1-mini` | 8,683 | 85.6% | $0.001676 | — |
| 14 | tool-edit-4 | yes | 11,840 | standard | `openai:gpt-4.1-mini` | 10,281 | 86.8% | $0.001876 | — |
| 15 | deep-ctx-1 | yes | 13,739 | standard | `openai:gpt-4.1-mini` | 11,980 | 87.2% | $0.002126 | — |
| 16 | deep-ctx-2 | yes | 15,641 | standard | `openai:gpt-4.1-mini` | 13,879 | 88.7% | $0.002317 | — |
| 17 | deep-ctx-3 | yes | 16,741 | frontier | `hopscotch:openai-main/gpt-5` | 0 | 0.0% | $0.022326 | ← `openai:gpt-4.1-mini` |
| 18 | deep-ctx-4 | no | 16,638 | frontier | `hopscotch:openai-main/gpt-5` | 16,638 | 100.0% | $0.003480 | — |
| 19 | large-out | yes | 17,468 | frontier | `hopscotch:openai-main/gpt-5` | 16,778 | 96.0% | $0.004360 | — |
| 20 | wrap-up | no | 17,367 | frontier | `hopscotch:openai-main/gpt-5` | 17,367 | 100.0% | $0.003571 | — |

## 2. Opt-In Session Pinning: `x-shipyard-session: sess-coding-20`

| Turn | Phase | Tools | Prompt tok | Tier | Provider / Model | Cache read tok | Cached % | Cost ($) | Switch |
| ---: | --- | :---: | ---: | --- | --- | ---: | ---: | ---: | --- |
| 1 | plan-1 | no | 106 | economy | `hopscotch:openai-main/gpt-4o-mini` | 0 | 0.0% | $0.000100 | — |
| 2 | plan-2 | no | 136 | economy | `hopscotch:openai-main/gpt-4o-mini` | 136 | 100.0% | $0.000094 | — |
| 3 | plan-3 | no | 167 | economy | `hopscotch:openai-main/gpt-4o-mini` | 167 | 100.0% | $0.000097 | — |
| 4 | tool-read-1 | yes | 947 | standard | `openai:gpt-4.1-mini` | 0 | 0.0% | $0.000603 | ← `hopscotch:openai-main/gpt-4o-mini` (tier_escalation) |
| 5 | tool-read-2 | yes | 1,594 | standard | `openai:gpt-4.1-mini` | 1,087 | 68.2% | $0.000536 | — |
| 6 | chat-clarify-1 | no | 1,491 | standard | `openai:gpt-4.1-mini` | 1,491 | 100.0% | $0.000373 | — |
| 7 | tool-edit-1 | yes | 2,722 | standard | `openai:gpt-4.1-mini` | 1,631 | 59.9% | $0.000824 | — |
| 8 | tool-read-3 | yes | 4,117 | standard | `openai:gpt-4.1-mini` | 2,862 | 69.5% | $0.001012 | — |
| 9 | status-check | no | 4,012 | standard | `openai:gpt-4.1-mini` | 4,012 | 100.0% | $0.000625 | — |
| 10 | tool-edit-2 | yes | 5,546 | standard | `openai:gpt-4.1-mini` | 4,152 | 74.9% | $0.001197 | — |
| 11 | tool-read-4 | yes | 7,044 | standard | `openai:gpt-4.1-mini` | 5,686 | 80.7% | $0.001336 | — |
| 12 | tool-edit-3 | yes | 8,540 | standard | `openai:gpt-4.1-mini` | 7,184 | 84.1% | $0.001485 | — |
| 13 | tool-read-5 | yes | 10,137 | standard | `openai:gpt-4.1-mini` | 8,680 | 85.6% | $0.001675 | — |
| 14 | tool-edit-4 | yes | 11,837 | standard | `openai:gpt-4.1-mini` | 10,277 | 86.8% | $0.001876 | — |
| 15 | deep-ctx-1 | yes | 13,735 | standard | `openai:gpt-4.1-mini` | 11,977 | 87.2% | $0.002125 | — |
| 16 | deep-ctx-2 | yes | 15,638 | standard | `openai:gpt-4.1-mini` | 13,875 | 88.7% | $0.002317 | — |
| 17 | deep-ctx-3 | yes | 16,737 | frontier | `hopscotch:openai-main/gpt-5` | 0 | 0.0% | $0.022321 | ← `openai:gpt-4.1-mini` (tier_escalation) |
| 18 | deep-ctx-4 | no | 16,635 | frontier | `hopscotch:openai-main/gpt-5` | 16,635 | 100.0% | $0.003479 | — |
| 19 | large-out | yes | 17,464 | frontier | `hopscotch:openai-main/gpt-5` | 16,775 | 96.1% | $0.004358 | — |
| 20 | wrap-up | no | 17,363 | frontier | `hopscotch:openai-main/gpt-5` | 17,363 | 100.0% | $0.003570 | — |
