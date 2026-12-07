# Evaluation Harness Report (2026-11-28, mode: `live`, n = 36)

Reproducible 36-task evaluation harness (`node --import tsx eval/run.mts --live`) across
3 agent task categories (`coding` = 12, `tool-use` = 12, `reasoning` = 12), comparing
`model: "auto"` against pinned `claude-sonnet-4-5` through `createGatewayApp`.

## Overall Comparison

| Configuration | Sample (`n`) | Pass rate | Coding (12) | Tool-use (12) | Reasoning (12) | p50 latency | p95 latency | Total metered cost | Routed models |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `model: "auto"` | 36 | **35/36 (97.2%)** | 12/12 | 12/12 | 11/12 | 1637 ms | 9360 ms | **$0.003934** (−96.3% vs pinned) | `openai:gpt-4o-mini` (24), `openai:gpt-4.1-mini` (12) |
| Pinned `claude-sonnet-4-5` | 36 | **36/36 (100.0%)** | 12/12 | 12/12 | 12/12 | 1727 ms | 4664 ms | **$0.105507** | `anthropic:claude-sonnet-4-5` (36) |

## Per-Task Breakdown

| Task ID | Category | `auto` routed model | `auto` | `auto` ms | `auto` cost | `sonnet-4-5` | `sonnet-4-5` ms | `sonnet-4-5` cost |
| --- | --- | --- | :---: | ---: | ---: | :---: | ---: | ---: |
| `code-01-clamp` | coding | `openai:gpt-4o-mini` | PASS | 1107ms | $0.000021 | PASS | 1510ms | $0.000744 |
| `code-02-chunk-array` | coding | `openai:gpt-4o-mini` | PASS | 1879ms | $0.000044 | PASS | 1721ms | $0.001251 |
| `code-03-dedupe-preserve` | coding | `openai:gpt-4o-mini` | PASS | 2001ms | $0.000041 | PASS | 1869ms | $0.001443 |
| `code-04-snake-to-camel` | coding | `openai:gpt-4o-mini` | PASS | 2388ms | $0.000060 | PASS | 1609ms | $0.000942 |
| `code-05-parse-kv` | coding | `openai:gpt-4o-mini` | PASS | 3898ms | $0.000092 | PASS | 2404ms | $0.002367 |
| `code-06-balanced-brackets` | coding | `openai:gpt-4o-mini` | PASS | 3006ms | $0.000088 | PASS | 2661ms | $0.002676 |
| `code-07-token-cost` | coding | `openai:gpt-4o-mini` | PASS | 1595ms | $0.000043 | PASS | 1212ms | $0.001266 |
| `code-08-iso-date-regex` | coding | `openai:gpt-4o-mini` | PASS | 1633ms | $0.000047 | PASS | 2927ms | $0.002841 |
| `code-09-retry-backoff` | coding | `openai:gpt-4o-mini` | PASS | 1096ms | $0.000030 | PASS | 1324ms | $0.000858 |
| `code-10-group-by` | coding | `openai:gpt-4o-mini` | PASS | 1637ms | $0.000047 | PASS | 1791ms | $0.001503 |
| `code-11-median` | coding | `openai:gpt-4o-mini` | PASS | 2972ms | $0.000071 | PASS | 1977ms | $0.001752 |
| `code-12-json-patch-null` | coding | `openai:gpt-4o-mini` | PASS | 2058ms | $0.000069 | PASS | 1727ms | $0.001503 |
| `tool-01-invoice-basic` | tool-use | `openai:gpt-4.1-mini` | PASS | 810ms | $0.000085 | PASS | 1614ms | $0.003417 |
| `tool-02-docs-billing` | tool-use | `openai:gpt-4.1-mini` | PASS | 682ms | $0.000074 | PASS | 1178ms | $0.003216 |
| `tool-03-git-diff` | tool-use | `openai:gpt-4.1-mini` | PASS | 850ms | $0.000080 | PASS | 1741ms | $0.003564 |
| `tool-04-tenant-spend` | tool-use | `openai:gpt-4.1-mini` | PASS | 838ms | $0.000070 | PASS | 1461ms | $0.003042 |
| `tool-05-disambiguate-security` | tool-use | `openai:gpt-4.1-mini` | PASS | 728ms | $0.000079 | PASS | 1104ms | $0.003219 |
| `tool-06-disambiguate-spend` | tool-use | `openai:gpt-4.1-mini` | PASS | 1111ms | $0.000100 | PASS | 1358ms | $0.003558 |
| `tool-07-fractional-price` | tool-use | `openai:gpt-4.1-mini` | PASS | 766ms | $0.000101 | PASS | 1523ms | $0.003711 |
| `tool-08-routing-docs` | tool-use | `openai:gpt-4.1-mini` | PASS | 1375ms | $0.000090 | PASS | 1476ms | $0.003480 |
| `tool-09-git-tags` | tool-use | `openai:gpt-4.1-mini` | PASS | 876ms | $0.000109 | PASS | 1641ms | $0.003726 |
| `tool-10-no-tool-when-irrelevant` | tool-use | `openai:gpt-4.1-mini` | PASS | 420ms | $0.000032 | PASS | 830ms | $0.001920 |
| `tool-11-api-docs-section` | tool-use | `openai:gpt-4.1-mini` | PASS | 769ms | $0.000092 | PASS | 1492ms | $0.003504 |
| `tool-12-quarter-spend` | tool-use | `openai:gpt-4.1-mini` | PASS | 753ms | $0.000116 | PASS | 1304ms | $0.003849 |
| `reason-01-cache-cost` | reasoning | `openai:gpt-4o-mini` | PASS | 8854ms | $0.000273 | PASS | 3276ms | $0.004305 |
| `reason-02-nous-discount` | reasoning | `openai:gpt-4o-mini` | PASS | 7723ms | $0.000219 | PASS | 2869ms | $0.003825 |
| `reason-03-pigeonhole` | reasoning | `openai:gpt-4o-mini` | PASS | 5549ms | $0.000185 | PASS | 4664ms | $0.003816 |
| `reason-04-channel-escrow` | reasoning | `openai:gpt-4o-mini` | PASS | 4756ms | $0.000169 | PASS | 2153ms | $0.002352 |
| `reason-05-syllogism` | reasoning | `openai:gpt-4o-mini` | PASS | 493ms | $0.000008 | PASS | 609ms | $0.000210 |
| `reason-06-rate-limit` | reasoning | `openai:gpt-4o-mini` | PASS | 9360ms | $0.000252 | PASS | 4353ms | $0.004641 |
| `reason-07-sla-availability` | reasoning | `openai:gpt-4o-mini` | PASS | 4044ms | $0.000126 | PASS | 2664ms | $0.002946 |
| `reason-08-break-even-turns` | reasoning | `openai:gpt-4o-mini` | FAIL | 9633ms | $0.000314 | PASS | 5448ms | $0.007608 |
| `reason-09-ring-eviction` | reasoning | `openai:gpt-4o-mini` | PASS | 5928ms | $0.000163 | PASS | 3620ms | $0.003891 |
| `reason-10-latency-p95` | reasoning | `openai:gpt-4o-mini` | PASS | 4928ms | $0.000172 | PASS | 3736ms | $0.004038 |
| `reason-11-context-overflow` | reasoning | `openai:gpt-4o-mini` | PASS | 3799ms | $0.000129 | PASS | 3662ms | $0.003621 |
| `reason-12-modular-cycle` | reasoning | `openai:gpt-4o-mini` | PASS | 8001ms | $0.000242 | PASS | 4091ms | $0.004902 |
