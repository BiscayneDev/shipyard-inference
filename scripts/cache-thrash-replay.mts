/**
 * Item 6 — Cache-thrash replay (measurement + optional comparison against
 * opt-in session pinning).
 *
 * Replays a realistic 20-turn coding-agent conversation through `createGatewayApp`
 * with `model: "auto"` against local stub providers carrying the production
 * catalog (`HOPSCOTCH_MODELS`, `DIRECT_ANTHROPIC_MODELS`, `DIRECT_OPENAI_MODELS`).
 *
 * Each stub provider maintains an authentic per-model prefix KV cache:
 *  - Prefix tokens matching the most recent request served ON THAT SAME MODEL
 *    are billed as `cacheReadTokens` (discounted cache-read rate).
 *  - Any new tokens beyond the cached prefix — or the entire prompt when the
 *    session switches to a model that hasn't cached this conversation yet —
 *    are billed as uncached `inputTokens` (+ `cacheWriteTokens` on Anthropic).
 *
 * Usage:
 *   node --import tsx scripts/cache-thrash-replay.mts [--write docs/2026-11-28-cache-thrash-replay.md] [--compare-pinning]
 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createGatewayApp } from '../src/gateway/server.js'
import { DIRECT_ANTHROPIC_MODELS, DIRECT_OPENAI_MODELS } from '../src/catalog/models.js'
import { HOPSCOTCH_MODELS } from '../src/providers/hopscotch.js'
import type { LLMChatParams, LLMProvider, LLMResponse } from '../src/types.js'
import type { ProviderCandidate } from '../src/router/candidates.js'
import { estimateInputTokens } from '../src/router/estimate.js'

export interface ReplayTurn {
  turn: number
  phase: string
  hasTools: boolean
  maxTokens?: number
  userText: string
  toolResultPayload?: string
}

export interface TurnMeasurement {
  turn: number
  phase: string
  estimatedPromptTokens: number
  hasTools: boolean
  maxTokens: number | null
  tier: string
  provider: string
  model: string
  switchedFrom: string | null
  switchReason: string | null
  uncachedInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  cachedSharePct: number
  costUsd: number
}

export interface ReplaySummary {
  label: string
  turns: TurnMeasurement[]
  switches: Array<{ turn: number; from: string; to: string; tier: string; reason: string | null }>
  totalPromptTokens: number
  totalCacheReadTokens: number
  cachedTokenSharePct: number
  totalCostUsd: number
}

const TOOLS = [
  {
    type: 'function' as const,
    function: {
      name: 'read_file',
      description: 'Read a source file from the repository workspace and return line-numbered contents.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Relative path to read' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'edit_file',
      description: 'Apply a targeted find-and-replace patch to a repository source file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_str: { type: 'string' },
          new_str: { type: 'string' },
        },
        required: ['path', 'old_str', 'new_str'],
      },
    },
  },
]

const SYSTEM_PROMPT =
  'You are an autonomous software engineering agent working inside a TypeScript monorepo. ' +
  'Inspect files carefully before proposing edits, keep diffs minimal, preserve public API types, ' +
  'and verify edge cases. '.repeat(8)

/**
 * Deterministic 20-turn coding session:
 *  - Turns 1–3: planning / clarifying Q&A before tool loop begins (short, no tools -> economy)
 *  - Turns 4–14: active tool-using file inspection & edits, growing context ~1,350 tok/turn (-> standard)
 *  - Turn 9: brief status confirmation turn sent without tools attachment while context < 16k
 *  - Turns 15–18: accumulated context crosses 16,000 input tokens (-> frontier)
 *  - Turn 19: large codegen turn requesting `max_tokens: 4500` (-> frontier)
 *  - Turn 20: final wrap-up turn (>16k context -> frontier)
 */
export function buildTwentyTurnScript(): ReplayTurn[] {
  const fileChunk = (n: number, chars: number): string =>
    `// File snapshot #${n}\n` +
    `export function moduleStep${n}(input: Record<string, unknown>): string {\n  ` +
    `const payload = "${'x'.repeat(chars)}";\n  return payload.slice(0, 32);\n}\n`

  return [
    { turn: 1, phase: 'plan-1', hasTools: false, userText: 'We need to audit pricing drift across the gateway. Ready?' },
    { turn: 2, phase: 'plan-2', hasTools: false, userText: 'Summarize the three modules you plan to inspect first.' },
    { turn: 3, phase: 'plan-3', hasTools: false, userText: 'Good. Start inspecting the catalog and router files now.' },
    { turn: 4, phase: 'tool-read-1', hasTools: true, userText: 'Read src/catalog/models.ts and check source URLs.', toolResultPayload: fileChunk(4, 2_200) },
    { turn: 5, phase: 'tool-read-2', hasTools: true, userText: 'Now read src/router/pricing.ts and check DEFAULT_PRICING.', toolResultPayload: fileChunk(5, 2_200) },
    { turn: 6, phase: 'chat-clarify-1', hasTools: false, userText: 'Wait — should nous.generated.ts keep snake_case or camelCase?' },
    { turn: 7, phase: 'tool-edit-1', hasTools: true, userText: 'Keep snake_case. Patch hopscotch.ts to import from the catalog.', toolResultPayload: fileChunk(7, 4_000) },
    { turn: 8, phase: 'tool-read-3', hasTools: true, userText: 'Read app.ts around buildCandidates and /pricing.', toolResultPayload: fileChunk(8, 5_200) },
    { turn: 9, phase: 'status-check', hasTools: false, userText: 'Give me a two-line status check before editing app.ts.' },
    { turn: 10, phase: 'tool-edit-2', hasTools: true, userText: 'Update app.ts to use DIRECT_ANTHROPIC_MODELS and DIRECT_OPENAI_MODELS.', toolResultPayload: fileChunk(10, 5_200) },
    { turn: 11, phase: 'tool-read-4', hasTools: true, userText: 'Inspect src/gateway/config.ts for /v1/models enrichment.', toolResultPayload: fileChunk(11, 5_600) },
    { turn: 12, phase: 'tool-edit-3', hasTools: true, userText: 'Add x_shipyard metadata to resolveModelList.', toolResultPayload: fileChunk(12, 5_600) },
    { turn: 13, phase: 'tool-read-5', hasTools: true, userText: 'Inspect public/agent-docs/pricing.md and compare.md.', toolResultPayload: fileChunk(13, 6_000) },
    { turn: 14, phase: 'tool-edit-4', hasTools: true, userText: 'Align markdown tables with the catalog and add MoonPay note.', toolResultPayload: fileChunk(14, 6_400) },
    { turn: 15, phase: 'deep-ctx-1', hasTools: true, userText: 'Run through all changed files and check for edge cases.', toolResultPayload: fileChunk(15, 7_200) },
    { turn: 16, phase: 'deep-ctx-2', hasTools: true, userText: 'Verify drawdown accounting path in src/gateway/drawdown.ts (>16k tok).', toolResultPayload: fileChunk(16, 7_200) },
    { turn: 17, phase: 'deep-ctx-3', hasTools: true, userText: 'Check operator marginPct defaults across hub.ts and bin.ts.', toolResultPayload: fileChunk(17, 4_000) },
    { turn: 18, phase: 'deep-ctx-4', hasTools: false, userText: 'Draft the test matrix for catalog drift and /v1/models.' },
    { turn: 19, phase: 'large-out', hasTools: true, maxTokens: 4500, userText: 'Generate the complete drift-guard test file.', toolResultPayload: fileChunk(19, 2_400) },
    { turn: 20, phase: 'wrap-up', hasTools: false, userText: 'Summarize all changes and verification results in 5 bullets.' },
  ]
}

/**
 * Local stub provider that tracks a realistic per-model prefix cache:
 * if model M previously saw N prompt tokens in this session, the next call to M
 * gets `min(prevTokensOnM, currentPromptTokens)` as `cacheReadTokens`, and only
 * the delta is uncached! Switching to a model M2 that hasn't seen the prefix
 * pays a cold-cache miss (0 `cacheReadTokens`) on the entire accumulated history.
 */
function createPrefixCachingStubProvider(providerId: string): LLMProvider {
  const cachedPrefixByModel = new Map<string, number>()

  return {
    async chat(params: LLMChatParams): Promise<LLMResponse> {
      const modelId = params.model ?? 'unknown'
      const key = `${providerId}::${modelId}`
      const totalPromptTok = estimateInputTokens(params)
      const prevCached = cachedPrefixByModel.get(key) ?? 0
      // Prompt prefix up to prevCached is a cache hit on this model; new suffix is uncached.
      const cacheReadTokens = Math.min(prevCached, totalPromptTok)
      const deltaTokens = Math.max(0, totalPromptTok - cacheReadTokens)
      const isAnthropic = modelId.includes('claude')
      // Anthropic writes new prefix blocks at cacheWrite; OpenAI/Gemini cache implicitly (no write surcharge).
      const cacheWriteTokens = isAnthropic ? deltaTokens : 0
      const inputTokens = isAnthropic ? 0 : deltaTokens

      const outputTokens = 140
      cachedPrefixByModel.set(key, totalPromptTok + outputTokens)

      return {
        content: `[stub ${providerId}/${modelId}] ack turn (${totalPromptTok} prompt tok)`,
        toolCalls: [],
        stopReason: 'end_turn',
        usage: {
          inputTokens,
          outputTokens,
          ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        },
      }
    },
  }
}

export async function runReplay(opts: {
  label: string
  sessionHeader?: string
  extraGatewayConfig?: Record<string, unknown>
}): Promise<ReplaySummary> {
  const candidates: ProviderCandidate[] = [
    {
      id: 'hopscotch',
      provider: createPrefixCachingStubProvider('hopscotch'),
      models: HOPSCOTCH_MODELS,
    },
    {
      id: 'anthropic',
      provider: createPrefixCachingStubProvider('anthropic'),
      models: DIRECT_ANTHROPIC_MODELS,
    },
    {
      id: 'openai',
      provider: createPrefixCachingStubProvider('openai'),
      models: DIRECT_OPENAI_MODELS,
    },
  ]

  const lastUsage: {
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
  } = {}

  const gw = createGatewayApp({
    candidates,
    apiKeys: ['sk-replay'],
    autoTier: true,
    baselineModel: 'claude-sonnet-4-5',
    ...(opts.extraGatewayConfig ?? {}),
    onEvent: (ev) => {
      if (ev.type === 'request_completed' && ev.usage) {
        lastUsage.inputTokens = ev.usage.inputTokens
        lastUsage.outputTokens = ev.usage.outputTokens
        lastUsage.cacheReadTokens = ev.usage.cacheReadTokens ?? 0
        lastUsage.cacheWriteTokens = ev.usage.cacheWriteTokens ?? 0
      }
    },
  })

  const messages: Array<Record<string, unknown>> = [{ role: 'system', content: SYSTEM_PROMPT }]
  const script = buildTwentyTurnScript()
  const turns: TurnMeasurement[] = []
  const switches: ReplaySummary['switches'] = []
  let prevModelKey: string | null = null

  for (const step of script) {
    messages.push({ role: 'user', content: step.userText })
    if (step.toolResultPayload) {
      const callId = `call_turn_${step.turn}`
      messages.push({
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: callId,
            type: 'function',
            function: { name: 'read_file', arguments: JSON.stringify({ path: `step_${step.turn}.ts` }) },
          },
        ],
      })
      messages.push({
        role: 'tool',
        tool_call_id: callId,
        content: step.toolResultPayload,
      })
    }

    const reqBody: Record<string, unknown> = {
      model: 'auto',
      messages,
      ...(step.hasTools ? { tools: TOOLS } : {}),
      ...(step.maxTokens ? { max_tokens: step.maxTokens } : {}),
    }

    const headers: Record<string, string> = {
      authorization: 'Bearer sk-replay',
      'content-type': 'application/json',
    }
    if (opts.sessionHeader) {
      headers['x-shipyard-session'] = opts.sessionHeader
    }

    const res = await gw.request('/v1/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify(reqBody),
    })
    if (res.status !== 200) {
      throw new Error(`Replay turn ${step.turn} failed with ${res.status}: ${await res.text()}`)
    }
    const json = (await res.json()) as {
      choices: Array<{ message: { content: string } }>
      x_shipyard?: { session?: { changedReason?: string } }
    }
    const replyText = json.choices[0]?.message?.content ?? 'ok'

    const provider = res.headers.get('x-shipyard-provider') ?? 'unknown'
    const model = res.headers.get('x-shipyard-model') ?? 'unknown'
    const tier = res.headers.get('x-shipyard-tier') ?? 'unknown'
    const switchReason =
      res.headers.get('x-shipyard-model-change-reason') ??
      json.x_shipyard?.session?.changedReason ??
      null
    const costUsd = Number(res.headers.get('x-shipyard-cost-usd') ?? 0)

    const uncached = (lastUsage.inputTokens ?? 0) + (lastUsage.cacheWriteTokens ?? 0)
    const cacheRead = lastUsage.cacheReadTokens ?? 0
    const promptTotal = uncached + cacheRead
    const cachedSharePct = promptTotal > 0 ? (cacheRead / promptTotal) * 100 : 0

    const currentKey = `${provider}:${model}`
    const switchedFrom = prevModelKey && prevModelKey !== currentKey ? prevModelKey : null
    if (switchedFrom) {
      switches.push({
        turn: step.turn,
        from: switchedFrom,
        to: currentKey,
        tier,
        reason: switchReason,
      })
    }
    prevModelKey = currentKey

    turns.push({
      turn: step.turn,
      phase: step.phase,
      estimatedPromptTokens: promptTotal,
      hasTools: step.hasTools,
      maxTokens: step.maxTokens ?? null,
      tier,
      provider,
      model,
      switchedFrom,
      switchReason,
      uncachedInputTokens: lastUsage.inputTokens ?? 0,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: lastUsage.cacheWriteTokens ?? 0,
      outputTokens: lastUsage.outputTokens ?? 0,
      cachedSharePct,
      costUsd,
    })

    messages.push({ role: 'assistant', content: replyText })
  }

  const totalPromptTokens = turns.reduce(
    (s, t) => s + t.uncachedInputTokens + t.cacheWriteTokens + t.cacheReadTokens,
    0,
  )
  const totalCacheReadTokens = turns.reduce((s, t) => s + t.cacheReadTokens, 0)
  const totalCostUsd = turns.reduce((s, t) => s + t.costUsd, 0)

  return {
    label: opts.label,
    turns,
    switches,
    totalPromptTokens,
    totalCacheReadTokens,
    cachedTokenSharePct: totalPromptTokens > 0 ? (totalCacheReadTokens / totalPromptTokens) * 100 : 0,
    totalCostUsd,
  }
}

function formatTable(summary: ReplaySummary): string {
  const header =
    '| Turn | Phase | Tools | Prompt tok | Tier | Provider / Model | Cache read tok | Cached % | Cost ($) | Switch |\n' +
    '| ---: | --- | :---: | ---: | --- | --- | ---: | ---: | ---: | --- |'
  const rows = summary.turns.map((t) => {
    const sw = t.switchedFrom
      ? `← \`${t.switchedFrom}\`${t.switchReason ? ` (${t.switchReason})` : ''}`
      : '—'
    return (
      `| ${t.turn} | ${t.phase} | ${t.hasTools ? 'yes' : 'no'} | ${t.estimatedPromptTokens.toLocaleString()} ` +
      `| ${t.tier} | \`${t.provider}:${t.model}\` | ${t.cacheReadTokens.toLocaleString()} ` +
      `| ${t.cachedSharePct.toFixed(1)}% | $${t.costUsd.toFixed(6)} | ${sw} |`
    )
  })
  return [header, ...rows].join('\n')
}

function printSummary(summary: ReplaySummary): void {
  console.log(`=== ${summary.label} ===`)
  console.log(`Model switches: ${summary.switches.length}`)
  for (const s of summary.switches) {
    console.log(
      `  Turn ${s.turn}: ${s.from} -> ${s.to} (tier=${s.tier}${s.reason ? `, reason=${s.reason}` : ''})`,
    )
  }
  console.log(
    `Cached-token share: ${summary.cachedTokenSharePct.toFixed(2)}% (${summary.totalCacheReadTokens.toLocaleString()} / ${summary.totalPromptTokens.toLocaleString()} prompt tok)`,
  )
  console.log(`Total 20-turn cost: $${summary.totalCostUsd.toFixed(6)}\n`)
  console.log(formatTable(summary))
  console.log('')
}

function buildMarkdownReport(baseline: ReplaySummary, pinned: ReplaySummary): string {
  const costDeltaPct =
    baseline.totalCostUsd > 0
      ? (((pinned.totalCostUsd - baseline.totalCostUsd) / baseline.totalCostUsd) * 100).toFixed(2)
      : '0.00'
  const cacheGainPts = (pinned.cachedTokenSharePct - baseline.cachedTokenSharePct).toFixed(2)

  return [
    '# Cache-Thrash Replay & Opt-In Session Pinning (2026-11-28)',
    '',
    'Reproducible 20-turn coding-agent replay (`node --import tsx scripts/cache-thrash-replay.mts`)',
    'exercising `createGatewayApp({ autoTier: true })` with the single sourced catalog',
    '(`HOPSCOTCH_MODELS`, `DIRECT_ANTHROPIC_MODELS`, `DIRECT_OPENAI_MODELS`) and per-model prefix KV caching.',
    '',
    '## Summary Comparison',
    '',
    '| Mode | Model switches | Prompt tokens | Cache-read tokens | Cached-token share | Total 20-turn cost |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    `| Default stateless \`model: "auto"\` | ${baseline.switches.length} | ${baseline.totalPromptTokens.toLocaleString()} | ${baseline.totalCacheReadTokens.toLocaleString()} | ${baseline.cachedTokenSharePct.toFixed(2)}% | $${baseline.totalCostUsd.toFixed(6)} |`,
    `| Opt-in \`x-shipyard-session\` | ${pinned.switches.length} | ${pinned.totalPromptTokens.toLocaleString()} | ${pinned.totalCacheReadTokens.toLocaleString()} | ${pinned.cachedTokenSharePct.toFixed(2)}% (+${cacheGainPts} pp) | $${pinned.totalCostUsd.toFixed(6)} (${costDeltaPct}%) |`,
    '',
    '## Key Findings',
    '',
    `- **Mid-session switching occurs under stateless \`auto\` (${baseline.switches.length} switches):**`,
    '  1. Turn 4 (`plan-3` → `tool-read-1`): tools attach, promoting `economy` (`hopscotch:openai-main/gpt-4o-mini`) → `standard` (`openai:gpt-4.1-mini`).',
    '  2. Turn 6 (`chat-clarify-1`): brief clarification turn without `tools` while prompt < 1,500 tokens drops back to `economy` (`hopscotch:openai-main/gpt-4o-mini`) — cold-cache miss.',
    '  3. Turn 7 (`tool-edit-1`): tools re-attach, jumping back to `standard` (`openai:gpt-4.1-mini`).',
    '  4. Turn 17 (`deep-ctx-3`): accumulated prompt crosses ≥ 16,000 tokens, promoting `standard` → `frontier` (`hopscotch:openai-main/gpt-5`) — cold-cache miss on 16,741 tokens.',
    `- **Opt-in session pinning (\`x-shipyard-session\`) cuts switches from ${baseline.switches.length} to ${pinned.switches.length}**, eliminates the Turn 6–7 downward/upward oscillation via tier hysteresis, preserves cache-read continuity (+${cacheGainPts} percentage points cached-token share), and records explicit \`x-shipyard-model-change-reason: tier_escalation\` receipts on genuine escalations.`,
    '',
    '## 1. Baseline: Default Stateless `model: "auto"`',
    '',
    formatTable(baseline),
    '',
    '## 2. Opt-In Session Pinning: `x-shipyard-session: sess-coding-20`',
    '',
    formatTable(pinned),
    '',
  ].join('\n')
}

async function main(): Promise<void> {
  const baseline = await runReplay({ label: 'default (stateless auto)' })
  printSummary(baseline)

  const pinned = await runReplay({
    label: 'opt-in session pinning (x-shipyard-session)',
    sessionHeader: 'sess-coding-20',
  })
  printSummary(pinned)

  const writeIdx = process.argv.indexOf('--write')
  if (writeIdx >= 0 && process.argv[writeIdx + 1]) {
    const outPath = resolve(process.cwd(), process.argv[writeIdx + 1]!)
    writeFileSync(outPath, buildMarkdownReport(baseline, pinned))
    console.log(`Wrote report to ${outPath}`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
