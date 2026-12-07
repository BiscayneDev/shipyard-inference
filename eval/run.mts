/**
 * Item 8 — Small eval harness runner (36 tasks across coding, tool-use, reasoning).
 *
 * Runs every task in `eval/tasks.ts` through `createGatewayApp` comparing:
 *  1. `model: "auto"` (auto-tiered, cost-optimized across configured routes)
 *  2. Pinned reference baseline (`claude-sonnet-4-5`)
 *
 * Modes:
 *  - `--offline` (default when upstream keys are absent): deterministic fixture
 *    providers that exercise the real gateway, router, auto-tiering, OpenAI
 *    tool_calls round-trip, and cost accounting with zero network spend.
 *  - `--live`: uses `AnthropicProvider` + `OpenAIProvider` from env keys and
 *    records real pass rate, p50/p95 latency, and metered cost per run.
 *
 * Usage:
 *   node --import tsx eval/run.mts [--live] [--write docs/2026-11-28-eval-results.md]
 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createGatewayApp } from '../src/gateway/server.js'
import { DIRECT_ANTHROPIC_MODELS, DIRECT_OPENAI_MODELS } from '../src/catalog/models.js'
import { AnthropicProvider } from '../src/providers/anthropic.js'
import { OpenAIProvider } from '../src/providers/openai.js'
import type { ProviderCandidate } from '../src/router/candidates.js'
import type { LLMChatParams, LLMProvider, LLMResponse } from '../src/types.js'
import { EVAL_TASKS, type EvalCategory, type EvalTask } from './tasks.js'

export interface TaskRunResult {
  taskId: string
  category: EvalCategory
  requestedModel: string
  routedProvider: string
  routedModel: string
  tier: string
  pass: boolean
  detail: string
  latencyMs: number
  costUsd: number
}

export interface SuiteRunSummary {
  mode: 'live' | 'offline'
  runDate: string
  label: string
  requestedModel: string
  n: number
  passed: number
  passRatePct: number
  byCategory: Record<EvalCategory, { n: number; passed: number; passRatePct: number }>
  p50LatencyMs: number
  p95LatencyMs: number
  totalCostUsd: number
  modelBreakdown: Record<string, number>
  results: TaskRunResult[]
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]!
}

function createOfflineFixtureProvider(providerId: string): LLMProvider {
  const byPrompt = new Map<string, EvalTask>()
  for (const t of EVAL_TASKS) byPrompt.set(t.prompt, t)

  return {
    async chat(params: LLMChatParams): Promise<LLMResponse> {
      const userMsg = params.messages.find((m) => m.role === 'user')
      const text = typeof userMsg?.content === 'string' ? userMsg.content : ''
      const task = byPrompt.get(text)
      const golden = task?.goldenResponse ?? { content: 'ok' }
      return {
        content: golden.content,
        toolCalls: (golden.toolCalls ?? []).map((tc, idx) => ({
          id: `call_${providerId}_${idx}`,
          name: tc.name,
          input: tc.arguments,
        })),
        stopReason: golden.toolCalls && golden.toolCalls.length > 0 ? 'tool_use' : 'end_turn',
        usage: {
          inputTokens: Math.max(40, Math.ceil(text.length / 4)),
          outputTokens: 48,
        },
      }
    },
  }
}

export function buildEvalCandidates(mode: 'live' | 'offline'): ProviderCandidate[] {
  if (mode === 'live') {
    const out: ProviderCandidate[] = []
    if (process.env.ANTHROPIC_API_KEY) {
      out.push({
        id: 'anthropic',
        provider: new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY, promptCaching: false }),
        models: DIRECT_ANTHROPIC_MODELS,
      })
    }
    if (process.env.OPENAI_API_KEY) {
      out.push({
        id: 'openai',
        provider: new OpenAIProvider({ apiKey: process.env.OPENAI_API_KEY }),
        models: DIRECT_OPENAI_MODELS,
      })
    }
    if (out.length === 0) {
      throw new Error('Live eval requested (--live) but neither ANTHROPIC_API_KEY nor OPENAI_API_KEY is set.')
    }
    return out
  }

  return [
    {
      id: 'anthropic',
      provider: createOfflineFixtureProvider('anthropic'),
      models: DIRECT_ANTHROPIC_MODELS,
    },
    {
      id: 'openai',
      provider: createOfflineFixtureProvider('openai'),
      models: DIRECT_OPENAI_MODELS,
    },
  ]
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  async function loop(): Promise<void> {
    while (true) {
      const i = nextIdx++
      if (i >= items.length) return
      results[i] = await worker(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => loop()))
  return results
}

export async function runEvalSuite(opts: {
  mode: 'live' | 'offline'
  requestedModel: string
  label: string
  tasks?: readonly EvalTask[]
  concurrency?: number
}): Promise<SuiteRunSummary> {
  const tasks = opts.tasks ?? EVAL_TASKS
  const candidates = buildEvalCandidates(opts.mode)
  const app = createGatewayApp({
    candidates,
    apiKeys: ['sk-eval'],
    autoTier: true,
    baselineModel: 'claude-sonnet-4-5',
  })

  const results = await runWithConcurrency(tasks, opts.concurrency ?? 6, async (task): Promise<TaskRunResult> => {
    const started = performance.now()
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: 'Bearer sk-eval',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: opts.requestedModel,
        temperature: 0,
        max_tokens: task.maxTokens ?? 256,
        messages: [
          ...(task.system ? [{ role: 'system', content: task.system }] : []),
          { role: 'user', content: task.prompt },
        ],
        ...(task.tools ? { tools: task.tools } : {}),
      }),
    })
    const latencyMs = Math.round(performance.now() - started)

    if (res.status !== 200) {
      const errBody = await res.text()
      return {
        taskId: task.id,
        category: task.category,
        requestedModel: opts.requestedModel,
        routedProvider: res.headers.get('x-shipyard-provider') ?? 'error',
        routedModel: res.headers.get('x-shipyard-model') ?? 'error',
        tier: res.headers.get('x-shipyard-tier') ?? 'none',
        pass: false,
        detail: `HTTP ${res.status}: ${errBody.slice(0, 120)}`,
        latencyMs,
        costUsd: 0,
      }
    }

    const json = (await res.json()) as {
      choices: Array<{
        message: {
          content: string | null
          tool_calls?: Array<{ function: { name: string; arguments: string } }>
        }
      }>
    }
    const msg = json.choices[0]?.message
    const content = msg?.content ?? ''
    const parsedCalls = (msg?.tool_calls ?? []).map((tc) => {
      let args: Record<string, unknown> = {}
      try {
        args = JSON.parse(tc.function.arguments) as Record<string, unknown>
      } catch {
        args = {}
      }
      return { name: tc.function.name, arguments: args }
    })

    const verdict = task.verify({ content, toolCalls: parsedCalls })
    return {
      taskId: task.id,
      category: task.category,
      requestedModel: opts.requestedModel,
      routedProvider: res.headers.get('x-shipyard-provider') ?? 'unknown',
      routedModel: res.headers.get('x-shipyard-model') ?? 'unknown',
      tier: res.headers.get('x-shipyard-tier') ?? 'pinned',
      pass: verdict.pass,
      detail: verdict.detail,
      latencyMs,
      costUsd: Number(res.headers.get('x-shipyard-cost-usd') ?? 0),
    }
  })

  const passed = results.filter((r) => r.pass).length
  const sortedLatencies = results.map((r) => r.latencyMs).sort((a, b) => a - b)
  const totalCostUsd = results.reduce((s, r) => s + r.costUsd, 0)

  const categories: EvalCategory[] = ['coding', 'tool-use', 'reasoning']
  const byCategory = {} as SuiteRunSummary['byCategory']
  for (const cat of categories) {
    const sub = results.filter((r) => r.category === cat)
    const subPass = sub.filter((r) => r.pass).length
    byCategory[cat] = {
      n: sub.length,
      passed: subPass,
      passRatePct: sub.length > 0 ? (subPass / sub.length) * 100 : 0,
    }
  }

  const modelBreakdown: Record<string, number> = {}
  for (const r of results) {
    const k = `${r.routedProvider}:${r.routedModel}`
    modelBreakdown[k] = (modelBreakdown[k] ?? 0) + 1
  }

  return {
    mode: opts.mode,
    runDate: new Date().toISOString().slice(0, 10),
    label: opts.label,
    requestedModel: opts.requestedModel,
    n: results.length,
    passed,
    passRatePct: results.length > 0 ? (passed / results.length) * 100 : 0,
    byCategory,
    p50LatencyMs: percentile(sortedLatencies, 50),
    p95LatencyMs: percentile(sortedLatencies, 95),
    totalCostUsd,
    modelBreakdown,
    results,
  }
}

export function buildEvalMarkdown(autoRun: SuiteRunSummary, refRun: SuiteRunSummary): string {
  const costSavingPct =
    refRun.totalCostUsd > 0
      ? (((refRun.totalCostUsd - autoRun.totalCostUsd) / refRun.totalCostUsd) * 100).toFixed(1)
      : '0.0'

  const autoModels = Object.entries(autoRun.modelBreakdown)
    .map(([k, count]) => `\`${k}\` (${count})`)
    .join(', ')
  const refModels = Object.entries(refRun.modelBreakdown)
    .map(([k, count]) => `\`${k}\` (${count})`)
    .join(', ')

  const perTaskRows = autoRun.results.map((a, idx) => {
    const r = refRun.results[idx]!
    return (
      `| \`${a.taskId}\` | ${a.category} | \`${a.routedProvider}:${a.routedModel}\` ` +
      `| ${a.pass ? 'PASS' : 'FAIL'} | ${a.latencyMs}ms | $${a.costUsd.toFixed(6)} ` +
      `| ${r.pass ? 'PASS' : 'FAIL'} | ${r.latencyMs}ms | $${r.costUsd.toFixed(6)} |`
    )
  })

  return [
    `# Evaluation Harness Report (${autoRun.runDate}, mode: \`${autoRun.mode}\`, n = ${autoRun.n})`,
    '',
    'Reproducible 36-task evaluation harness (`node --import tsx eval/run.mts --live`) across',
    '3 agent task categories (`coding` = 12, `tool-use` = 12, `reasoning` = 12), comparing',
    '`model: "auto"` against pinned `claude-sonnet-4-5` through `createGatewayApp`.',
    '',
    '## Overall Comparison',
    '',
    '| Configuration | Sample (`n`) | Pass rate | Coding (12) | Tool-use (12) | Reasoning (12) | p50 latency | p95 latency | Total metered cost | Routed models |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    `| \`model: "auto"\` | ${autoRun.n} | **${autoRun.passed}/${autoRun.n} (${autoRun.passRatePct.toFixed(1)}%)** | ${autoRun.byCategory.coding.passed}/12 | ${autoRun.byCategory['tool-use'].passed}/12 | ${autoRun.byCategory.reasoning.passed}/12 | ${autoRun.p50LatencyMs} ms | ${autoRun.p95LatencyMs} ms | **$${autoRun.totalCostUsd.toFixed(6)}** (−${costSavingPct}% vs pinned) | ${autoModels} |`,
    `| Pinned \`claude-sonnet-4-5\` | ${refRun.n} | **${refRun.passed}/${refRun.n} (${refRun.passRatePct.toFixed(1)}%)** | ${refRun.byCategory.coding.passed}/12 | ${refRun.byCategory['tool-use'].passed}/12 | ${refRun.byCategory.reasoning.passed}/12 | ${refRun.p50LatencyMs} ms | ${refRun.p95LatencyMs} ms | **$${refRun.totalCostUsd.toFixed(6)}** | ${refModels} |`,
    '',
    '## Per-Task Breakdown',
    '',
    '| Task ID | Category | `auto` routed model | `auto` | `auto` ms | `auto` cost | `sonnet-4-5` | `sonnet-4-5` ms | `sonnet-4-5` cost |',
    '| --- | --- | --- | :---: | ---: | ---: | :---: | ---: | ---: |',
    ...perTaskRows,
    '',
  ].join('\n')
}

async function main(): Promise<void> {
  const isLive = process.argv.includes('--live')
  const mode: 'live' | 'offline' = isLive ? 'live' : 'offline'

  console.log(`Running 36-task eval suite (mode=${mode})...`)
  const autoRun = await runEvalSuite({
    mode,
    requestedModel: 'auto',
    label: 'model: auto',
    concurrency: isLive ? 6 : 12,
  })
  const refRun = await runEvalSuite({
    mode,
    requestedModel: 'claude-sonnet-4-5',
    label: 'pinned claude-sonnet-4-5',
    concurrency: isLive ? 6 : 12,
  })

  const report = buildEvalMarkdown(autoRun, refRun)
  console.log('\n' + report.split('## Per-Task Breakdown')[0]!.trim())

  const failures = [
    ...autoRun.results.filter((r) => !r.pass).map((r) => `[auto] ${r.taskId}: ${r.detail}`),
    ...refRun.results.filter((r) => !r.pass).map((r) => `[sonnet-4-5] ${r.taskId}: ${r.detail}`),
  ]
  if (failures.length > 0) {
    console.log('\nFailures:')
    for (const f of failures) console.log(`  - ${f}`)
  }

  const writeIdx = process.argv.indexOf('--write')
  if (writeIdx >= 0 && process.argv[writeIdx + 1]) {
    const outPath = resolve(process.cwd(), process.argv[writeIdx + 1]!)
    writeFileSync(outPath, report)
    console.log(`\nWrote eval report to ${outPath}`)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
