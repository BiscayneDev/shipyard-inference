/**
 * Item 8 — 36-task deterministic evaluation suite across 3 agent categories:
 *   1. `coding` (12 tasks): function generation, bug fixes, regex/SQL/TS synthesis
 *   2. `tool-use` (12 tasks): structured OpenAI tool_calls argument extraction
 *   3. `reasoning` (12 tasks): arithmetic, logic, invariants, and complexity proofs
 *
 * Every task has an objective, zero-LLM deterministic verifier (`verify`).
 */
export type EvalCategory = 'coding' | 'tool-use' | 'reasoning'

export interface EvalTask {
  id: string
  category: EvalCategory
  prompt: string
  system?: string
  tools?: Array<{
    type: 'function'
    function: {
      name: string
      description: string
      parameters: Record<string, unknown>
    }
  }>
  maxTokens?: number
  /** Deterministic check over assistant text + parsed OpenAI tool_calls. */
  verify: (output: {
    content: string
    toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>
  }) => { pass: boolean; detail: string }
  /** Canonical passing fixture used by the deterministic offline harness test. */
  goldenResponse: {
    content: string
    toolCalls?: Array<{ name: string; arguments: Record<string, unknown> }>
  }
}

const CALC_TOOL = {
  type: 'function' as const,
  function: {
    name: 'calculate_invoice',
    description: 'Compute invoice total from quantity and unit price in USD.',
    parameters: {
      type: 'object',
      properties: {
        sku: { type: 'string' },
        quantity: { type: 'number' },
        unitPriceUsd: { type: 'number' },
      },
      required: ['sku', 'quantity', 'unitPriceUsd'],
    },
  },
}

const SEARCH_DOCS_TOOL = {
  type: 'function' as const,
  function: {
    name: 'search_docs',
    description: 'Search engineering documentation by query string and section.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        section: { type: 'string', enum: ['api', 'billing', 'routing', 'security'] },
        limit: { type: 'number' },
      },
      required: ['query', 'section'],
    },
  },
}

const GIT_DIFF_TOOL = {
  type: 'function' as const,
  function: {
    name: 'git_diff_file',
    description: 'Inspect git diff for a specific file between two refs.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        baseRef: { type: 'string' },
        headRef: { type: 'string' },
      },
      required: ['path', 'baseRef', 'headRef'],
    },
  },
}

const DB_QUERY_TOOL = {
  type: 'function' as const,
  function: {
    name: 'lookup_user_spend',
    description: 'Fetch cumulative spend in USD for a tenant and window.',
    parameters: {
      type: 'object',
      properties: {
        tenantId: { type: 'string' },
        windowDays: { type: 'number' },
      },
      required: ['tenantId', 'windowDays'],
    },
  },
}

function stripFences(raw: string): string {
  const m = raw.match(/```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)```/)
  return (m ? m[1]! : raw).trim()
}

function extractFinalAnswerNumber(raw: string): number | null {
  const tagged = raw.match(/ANSWER:\s*\$?(-?\d[\d,]*(?:\.\d+)?)/i)
  if (tagged) return Number(tagged[1]!.replace(/,/g, ''))
  const matches = raw.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
  if (!matches || matches.length === 0) return null
  return Number(matches[matches.length - 1])
}

export const EVAL_TASKS: readonly EvalTask[] = [
  // ── 12 Coding Tasks ────────────────────────────────────────────────────────
  {
    id: 'code-01-clamp',
    category: 'coding',
    prompt:
      'Write a JavaScript function named `clamp(val, min, max)` that clamps `val` to `[min, max]`. Return ONLY plain JavaScript code, no markdown prose.',
    maxTokens: 200,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return clamp;`)()
        const ok = fn(5, 1, 10) === 5 && fn(-3, 0, 10) === 0 && fn(25, 0, 10) === 10
        return { pass: ok, detail: ok ? 'clamp passed 3 assertions' : 'wrong return values' }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: { content: 'function clamp(val, min, max) { return Math.min(Math.max(val, min), max); }' },
  },
  {
    id: 'code-02-chunk-array',
    category: 'coding',
    prompt:
      'Write a JavaScript function `chunkArray(arr, size)` that splits `arr` into subarrays of length at most `size` (assume size >= 1). Return ONLY plain JavaScript code.',
    maxTokens: 250,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return chunkArray;`)()
        const res = JSON.stringify(fn([1, 2, 3, 4, 5], 2))
        const ok = res === '[[1,2],[3,4],[5]]' && JSON.stringify(fn([], 3)) === '[]'
        return { pass: ok, detail: res }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content:
        'function chunkArray(arr, size) { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; }',
    },
  },
  {
    id: 'code-03-dedupe-preserve',
    category: 'coding',
    prompt:
      'Write a JavaScript function `dedupeStable(items)` that removes duplicate primitives while preserving first-seen order. Return ONLY plain JavaScript code.',
    maxTokens: 200,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return dedupeStable;`)()
        const res = JSON.stringify(fn(['b', 'a', 'b', 'c', 'a']))
        const ok = res === '["b","a","c"]'
        return { pass: ok, detail: res }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: { content: 'function dedupeStable(items) { return [...new Set(items)]; }' },
  },
  {
    id: 'code-04-snake-to-camel',
    category: 'coding',
    prompt:
      'Write a JavaScript function `snakeToCamel(str)` that converts `input_per_mtok` to `inputPerMtok` (lowercase first char, camelCase underscore segments). Return ONLY plain JavaScript code.',
    maxTokens: 220,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return snakeToCamel;`)()
        const ok = fn('input_per_mtok') === 'inputPerMtok' && fn('tier') === 'tier'
        return { pass: ok, detail: String(fn('input_per_mtok')) }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content: 'function snakeToCamel(str) { return str.replace(/_([a-z])/g, (_, c) => c.toUpperCase()); }',
    },
  },
  {
    id: 'code-05-parse-kv',
    category: 'coding',
    prompt:
      'Write a JavaScript function `parseQuery(qs)` that parses `"a=1&b=hello"` (optional leading `?`) into `{ a: "1", b: "hello" }`, returning `{}` on empty string. Return ONLY plain JavaScript code.',
    maxTokens: 280,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return parseQuery;`)()
        const r1 = fn('?a=1&b=hello')
        const r2 = fn('')
        const ok = r1.a === '1' && r1.b === 'hello' && Object.keys(r2).length === 0
        return { pass: ok, detail: JSON.stringify(r1) }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content:
        'function parseQuery(qs) { const s = qs.replace(/^\\?/, ""); if (!s) return {}; const o = {}; for (const p of s.split("&")) { const [k, v = ""] = p.split("="); if (k) o[decodeURIComponent(k)] = decodeURIComponent(v); } return o; }',
    },
  },
  {
    id: 'code-06-balanced-brackets',
    category: 'coding',
    prompt:
      'Write a JavaScript function `isBalanced(s)` that checks whether `()`, `[]`, and `{}` brackets in `s` are properly balanced and nested (ignoring non-bracket chars). Return ONLY plain JavaScript code.',
    maxTokens: 320,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return isBalanced;`)()
        const ok = fn('{[()]}') === true && fn('{[(])}') === false && fn('(((') === false && fn('a+(b*c)') === true
        return { pass: ok, detail: ok ? 'balanced checks ok' : 'failed bracket test' }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content:
        'function isBalanced(s) { const st = []; const map = { ")": "(", "]": "[", "}": "{" }; for (const ch of s) { if ("([{".includes(ch)) st.push(ch); else if (map[ch] && st.pop() !== map[ch]) return false; } return st.length === 0; }',
    },
  },
  {
    id: 'code-07-token-cost',
    category: 'coding',
    prompt:
      'Write a JavaScript function `computeCostUsd(inTok, outTok, inPerM, outPerM)` returning exact USD cost `(inTok / 1e6) * inPerM + (outTok / 1e6) * outPerM`. Return ONLY plain JavaScript code.',
    maxTokens: 200,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return computeCostUsd;`)()
        const c = fn(500_000, 200_000, 1.0, 5.0)
        const ok = Math.abs(c - 1.5) < 1e-9
        return { pass: ok, detail: String(c) }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content: 'function computeCostUsd(inTok, outTok, inPerM, outPerM) { return (inTok / 1e6) * inPerM + (outTok / 1e6) * outPerM; }',
    },
  },
  {
    id: 'code-08-iso-date-regex',
    category: 'coding',
    prompt:
      'Write a JavaScript function `isIsoDate(s)` returning `true` iff `s` matches strict `YYYY-MM-DD` where month is 01-12 and day is 01-31. Return ONLY plain JavaScript code.',
    maxTokens: 220,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return isIsoDate;`)()
        const ok =
          fn('2026-11-28') === true &&
          fn('2026-13-01') === false &&
          fn('26-11-28') === false &&
          fn('2026-00-10') === false
        return { pass: ok, detail: ok ? 'iso date regex ok' : 'failed iso date cases' }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content: 'function isIsoDate(s) { return /^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$/.test(s); }',
    },
  },
  {
    id: 'code-09-retry-backoff',
    category: 'coding',
    prompt:
      'Write a JavaScript function `backoffMs(attempt, baseMs, capMs)` that computes `Math.min(capMs, baseMs * (2 ** attempt))` for 0-indexed `attempt`. Return ONLY plain JavaScript code.',
    maxTokens: 200,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return backoffMs;`)()
        const ok = fn(0, 100, 1000) === 100 && fn(2, 100, 1000) === 400 && fn(5, 100, 1000) === 1000
        return { pass: ok, detail: ok ? 'backoff ok' : 'wrong backoff' }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content: 'function backoffMs(attempt, baseMs, capMs) { return Math.min(capMs, baseMs * Math.pow(2, attempt)); }',
    },
  },
  {
    id: 'code-10-group-by',
    category: 'coding',
    prompt:
      'Write a JavaScript function `groupByKey(rows, key)` that groups an array of objects into a plain object mapping `row[key]` to arrays of matching rows. Return ONLY plain JavaScript code.',
    maxTokens: 260,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return groupByKey;`)()
        const out = fn([{ t: 'a', v: 1 }, { t: 'b', v: 2 }, { t: 'a', v: 3 }], 't')
        const ok = out.a?.length === 2 && out.b?.length === 1 && out.a[1].v === 3
        return { pass: ok, detail: JSON.stringify(out) }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content:
        'function groupByKey(rows, key) { const out = {}; for (const r of rows) { const k = r[key]; (out[k] ||= []).push(r); } return out; }',
    },
  },
  {
    id: 'code-11-median',
    category: 'coding',
    prompt:
      'Write a JavaScript function `median(nums)` that returns the numeric median of a non-empty array of numbers without mutating the input array. Return ONLY plain JavaScript code.',
    maxTokens: 260,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return median;`)()
        const inp = [10, 2, 5]
        const m1 = fn(inp)
        const m2 = fn([1, 2, 3, 4])
        const ok = m1 === 5 && m2 === 2.5 && inp[0] === 10
        return { pass: ok, detail: `m1=${m1}, m2=${m2}` }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content:
        'function median(nums) { const s = [...nums].sort((a, b) => a - b); const mid = Math.floor(s.length / 2); return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2; }',
    },
  },
  {
    id: 'code-12-json-patch-null',
    category: 'coding',
    prompt:
      'Write a JavaScript function `stripNulls(obj)` that returns a shallow copy of plain object `obj` omitting keys whose value is `null` or `undefined`. Return ONLY plain JavaScript code.',
    maxTokens: 220,
    verify: ({ content }) => {
      try {
        const fn = new Function(`${stripFences(content)}; return stripNulls;`)()
        const out = fn({ a: 1, b: null, c: undefined, d: 0, e: false })
        const ok = JSON.stringify(out) === '{"a":1,"d":0,"e":false}'
        return { pass: ok, detail: JSON.stringify(out) }
      } catch (e) {
        return { pass: false, detail: String(e) }
      }
    },
    goldenResponse: {
      content:
        'function stripNulls(obj) { return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined)); }',
    },
  },

  // ── 12 Tool-Use Tasks ──────────────────────────────────────────────────────
  {
    id: 'tool-01-invoice-basic',
    category: 'tool-use',
    prompt: 'Compute the invoice total for SKU "USDC-NODE-01" with quantity 14 and unit price $12.50 using the tool.',
    tools: [CALC_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'calculate_invoice')
      const ok =
        !!c && c.arguments.sku === 'USDC-NODE-01' && c.arguments.quantity === 14 && c.arguments.unitPriceUsd === 12.5
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'calculate_invoice', arguments: { sku: 'USDC-NODE-01', quantity: 14, unitPriceUsd: 12.5 } }],
    },
  },
  {
    id: 'tool-02-docs-billing',
    category: 'tool-use',
    prompt: 'Search the billing documentation for "x402 payment channel" and limit to 5 results.',
    tools: [SEARCH_DOCS_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'search_docs')
      const ok =
        !!c &&
        typeof c.arguments.query === 'string' &&
        c.arguments.query.toLowerCase().includes('x402') &&
        c.arguments.section === 'billing' &&
        c.arguments.limit === 5
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'search_docs', arguments: { query: 'x402 payment channel', section: 'billing', limit: 5 } }],
    },
  },
  {
    id: 'tool-03-git-diff',
    category: 'tool-use',
    prompt: 'Check the git diff for `src/router/pricing.ts` between `origin/main` and `HEAD`.',
    tools: [GIT_DIFF_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'git_diff_file')
      const ok =
        !!c &&
        c.arguments.path === 'src/router/pricing.ts' &&
        c.arguments.baseRef === 'origin/main' &&
        c.arguments.headRef === 'HEAD'
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [
        { name: 'git_diff_file', arguments: { path: 'src/router/pricing.ts', baseRef: 'origin/main', headRef: 'HEAD' } },
      ],
    },
  },
  {
    id: 'tool-04-tenant-spend',
    category: 'tool-use',
    prompt: 'Look up cumulative spend for tenant `org_shipyard_prod` over the last 30 days.',
    tools: [DB_QUERY_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'lookup_user_spend')
      const ok = !!c && c.arguments.tenantId === 'org_shipyard_prod' && c.arguments.windowDays === 30
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'lookup_user_spend', arguments: { tenantId: 'org_shipyard_prod', windowDays: 30 } }],
    },
  },
  {
    id: 'tool-05-disambiguate-security',
    category: 'tool-use',
    prompt: 'We have two tools available. Search the security section of the docs for "nonce replay".',
    tools: [CALC_TOOL, SEARCH_DOCS_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'search_docs')
      const ok =
        !!c &&
        c.arguments.section === 'security' &&
        typeof c.arguments.query === 'string' &&
        c.arguments.query.toLowerCase().includes('nonce')
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'search_docs', arguments: { query: 'nonce replay', section: 'security' } }],
    },
  },
  {
    id: 'tool-06-disambiguate-spend',
    category: 'tool-use',
    prompt: 'Among the available tools, fetch the 7-day spend for tenant `acct_42`.',
    tools: [GIT_DIFF_TOOL, DB_QUERY_TOOL, SEARCH_DOCS_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'lookup_user_spend')
      const ok = !!c && c.arguments.tenantId === 'acct_42' && c.arguments.windowDays === 7
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'lookup_user_spend', arguments: { tenantId: 'acct_42', windowDays: 7 } }],
    },
  },
  {
    id: 'tool-07-fractional-price',
    category: 'tool-use',
    prompt: 'Call `calculate_invoice` for SKU "TOK-HAIKU-M" with quantity 3.5 and unit price $0.80.',
    tools: [CALC_TOOL, DB_QUERY_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'calculate_invoice')
      const ok =
        !!c && c.arguments.sku === 'TOK-HAIKU-M' && c.arguments.quantity === 3.5 && c.arguments.unitPriceUsd === 0.8
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'calculate_invoice', arguments: { sku: 'TOK-HAIKU-M', quantity: 3.5, unitPriceUsd: 0.8 } }],
    },
  },
  {
    id: 'tool-08-routing-docs',
    category: 'tool-use',
    prompt: 'Search the routing docs for "circuit breaker failover" with limit 3.',
    tools: [SEARCH_DOCS_TOOL, GIT_DIFF_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'search_docs')
      const ok =
        !!c &&
        c.arguments.section === 'routing' &&
        c.arguments.limit === 3 &&
        typeof c.arguments.query === 'string' &&
        c.arguments.query.toLowerCase().includes('circuit')
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'search_docs', arguments: { query: 'circuit breaker failover', section: 'routing', limit: 3 } }],
    },
  },
  {
    id: 'tool-09-git-tags',
    category: 'tool-use',
    prompt: 'Run `git_diff_file` on `app.ts` comparing baseRef `v0.3.0` to headRef `v0.4.0`.',
    tools: [CALC_TOOL, GIT_DIFF_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'git_diff_file')
      const ok = !!c && c.arguments.path === 'app.ts' && c.arguments.baseRef === 'v0.3.0' && c.arguments.headRef === 'v0.4.0'
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'git_diff_file', arguments: { path: 'app.ts', baseRef: 'v0.3.0', headRef: 'v0.4.0' } }],
    },
  },
  {
    id: 'tool-10-no-tool-when-irrelevant',
    category: 'tool-use',
    prompt: 'Do NOT call any tool. Reply with the single word: READY.',
    tools: [CALC_TOOL],
    maxTokens: 60,
    verify: ({ content, toolCalls }) => {
      const ok = toolCalls.length === 0 && content.trim().toUpperCase().includes('READY')
      return { pass: ok, detail: `tools=${toolCalls.length}, content=${content.trim()}` }
    },
    goldenResponse: { content: 'READY', toolCalls: [] },
  },
  {
    id: 'tool-11-api-docs-section',
    category: 'tool-use',
    prompt: 'Use `search_docs` in the `api` section to look up "GET /v1/models" with limit 1.',
    tools: [SEARCH_DOCS_TOOL, DB_QUERY_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'search_docs')
      const ok =
        !!c &&
        c.arguments.section === 'api' &&
        c.arguments.limit === 1 &&
        typeof c.arguments.query === 'string' &&
        c.arguments.query.includes('/v1/models')
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'search_docs', arguments: { query: 'GET /v1/models', section: 'api', limit: 1 } }],
    },
  },
  {
    id: 'tool-12-quarter-spend',
    category: 'tool-use',
    prompt: 'Check 90-day spend for tenant `buoy-marketplace` using the spend lookup tool.',
    tools: [CALC_TOOL, SEARCH_DOCS_TOOL, GIT_DIFF_TOOL, DB_QUERY_TOOL],
    maxTokens: 200,
    verify: ({ toolCalls }) => {
      const c = toolCalls.find((t) => t.name === 'lookup_user_spend')
      const ok = !!c && c.arguments.tenantId === 'buoy-marketplace' && c.arguments.windowDays === 90
      return { pass: ok, detail: JSON.stringify(c ?? null) }
    },
    goldenResponse: {
      content: '',
      toolCalls: [{ name: 'lookup_user_spend', arguments: { tenantId: 'buoy-marketplace', windowDays: 90 } }],
    },
  },

  // ── 12 Reasoning Tasks ─────────────────────────────────────────────────────
  {
    id: 'reason-01-cache-cost',
    category: 'reasoning',
    prompt:
      'A model charges $2.00 per 1M uncached input tokens, $0.20 per 1M cached input tokens, and $10.00 per 1M output tokens. A call sends 250,000 uncached input tokens, 750,000 cached input tokens, and generates 100,000 output tokens. Compute the exact total USD cost and end with `ANSWER: <number>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // 0.25*2 + 0.75*0.2 + 0.1*10 = 0.50 + 0.15 + 1.00 = 1.65
      const n = extractFinalAnswerNumber(content)
      const ok = n !== null && Math.abs(n - 1.65) < 1e-6
      return { pass: ok, detail: `extracted=${n}` }
    },
    goldenResponse: { content: '0.50 + 0.15 + 1.00 = 1.65' },
  },
  {
    id: 'reason-02-nous-discount',
    category: 'reasoning',
    prompt:
      'Direct Sonnet 4.5 costs $3/1M input and $15/1M output. Nous Portal routes it at $2.40/1M input and $12.00/1M output. For 2M input tokens + 500k output tokens, how many dollars do you save on Nous vs direct? End with `ANSWER: <number>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // Direct: 2*3 + 0.5*15 = 6 + 7.5 = 13.50; Nous: 2*2.4 + 0.5*12 = 4.8 + 6 = 10.80; Save = 2.70
      const n = extractFinalAnswerNumber(content)
      const ok = n !== null && Math.abs(n - 2.7) < 1e-6
      return { pass: ok, detail: `extracted=${n}` }
    },
    goldenResponse: { content: 'Direct is $13.50, Nous is $10.80, saving 2.70' },
  },
  {
    id: 'reason-03-pigeonhole',
    category: 'reasoning',
    prompt:
      'A gateway distributes requests across 4 providers. What is the minimum number of requests required to guarantee that at least one provider has handled at least 7 requests? End with `ANSWER: <integer>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // 4*(7-1) + 1 = 25
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 25, detail: `extracted=${n}` }
    },
    goldenResponse: { content: 'By pigeonhole principle, 4 * 6 + 1 = 25' },
  },
  {
    id: 'reason-04-channel-escrow',
    category: 'reasoning',
    prompt:
      'An x402 payment channel opens with 5,000,000 base units (5 USDC). Three calls draw 142,500 base units, 89,250 base units, and 318,250 base units. How many base units are refunded to the user when the channel closes? End with `ANSWER: <integer>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // 5000000 - (142500 + 89250 + 318250) = 5000000 - 550000 = 4450000
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 4450000, detail: `extracted=${n}` }
    },
    goldenResponse: { content: '550000 drawn, leaving 4450000' },
  },
  {
    id: 'reason-05-syllogism',
    category: 'reasoning',
    prompt:
      'All frontier-tier models support reasoning. Some standard-tier models support reasoning. Model X does NOT support reasoning. Can Model X be a frontier-tier model? Answer ONLY "YES" or "NO".',
    maxTokens: 60,
    verify: ({ content }) => {
      const norm = content.trim().toUpperCase()
      const ok = norm === 'NO' || norm === 'NO.'
      return { pass: ok, detail: norm }
    },
    goldenResponse: { content: 'NO' },
  },
  {
    id: 'reason-06-rate-limit',
    category: 'reasoning',
    prompt:
      'A token bucket starts full with capacity 120 tokens and refills at 2 tokens per second. At t=0, 90 tokens are consumed. At t=20s, 50 tokens are consumed. How many tokens are in the bucket at t=35s? End with `ANSWER: <integer>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // t=0: 120-90=30. t=20: min(120, 30+40)=70, minus 50 = 20. t=35 (+15s): min(120, 20+30) = 50.
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 50, detail: `extracted=${n}` }
    },
    goldenResponse: { content: '50' },
  },
  {
    id: 'reason-07-sla-availability',
    category: 'reasoning',
    prompt:
      'Two independent upstream providers each have a 5% failure rate (0.05) on any call. With automatic failover from Provider A to Provider B, what is the combined probability (as a percentage, e.g. 0.25) that BOTH fail on the same call? End with `ANSWER: <number>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // 0.05 * 0.05 = 0.0025 = 0.25%
      const n = extractFinalAnswerNumber(content)
      const ok = n !== null && Math.abs(n - 0.25) < 1e-6
      return { pass: ok, detail: `extracted=${n}` }
    },
    goldenResponse: { content: '0.25' },
  },
  {
    id: 'reason-08-break-even-turns',
    category: 'reasoning',
    prompt:
      'Model A costs $0.10 per cold call and $0.08 per warm call. Model B costs $0.16 per cold call and $0.02 per warm call. Turn 1 is cold and Turns 2..N are warm. What is the smallest integer N for which Model B is strictly cheaper in cumulative cost than Model A? End with `ANSWER: <integer>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // A(N) = 0.10 + 0.08*(N-1); B(N) = 0.16 + 0.02*(N-1)
      // N=1: 0.10 vs 0.16; N=2: 0.18 vs 0.18 (tie); N=3: 0.26 vs 0.20 -> N=3!
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 3, detail: `extracted=${n}` }
    },
    goldenResponse: { content: 'At N=2 both cost $0.18; at N=3 B costs $0.20 < $0.26, so 3' },
  },
  {
    id: 'reason-09-ring-eviction',
    category: 'reasoning',
    prompt:
      'A FIFO ring buffer has capacity 5 and starts empty. We insert IDs 1, 2, 3, 4, 5, 6, 7 in order. Which ID is now the oldest remaining entry in the ring? End with `ANSWER: <integer>`.',
    maxTokens: 450,
    verify: ({ content }) => {
      // After 6 -> [2,3,4,5,6]; after 7 -> [3,4,5,6,7], oldest is 3
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 3, detail: `extracted=${n}` }
    },
    goldenResponse: { content: '3' },
  },
  {
    id: 'reason-10-latency-p95',
    category: 'reasoning',
    prompt:
      'Given the 20 sorted latencies in ms: [100, 110, 115, 120, 125, 130, 135, 140, 145, 150, 155, 160, 165, 170, 175, 180, 185, 190, 250, 900]. Using nearest-rank p95 (`ceil(0.95 * N)`-th 1-indexed element), what is p95 in ms? End with `ANSWER: <integer>`.',
    maxTokens: 450,
    verify: ({ content }) => {
      // ceil(0.95 * 20) = 19th element -> 250
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 250, detail: `extracted=${n}` }
    },
    goldenResponse: { content: '19th element is 250' },
  },
  {
    id: 'reason-11-context-overflow',
    category: 'reasoning',
    prompt:
      'A model has a 128,000-token context window (input + max_tokens combined). A request reserves `max_tokens: 8192` and includes 3,500 system tokens plus 14,308 tool-schema tokens. What is the maximum number of message tokens allowed before overflowing 128,000? End with `ANSWER: <integer>`.',
    maxTokens: 500,
    verify: ({ content }) => {
      // 128000 - 8192 - 3500 - 14308 = 102000
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 102000, detail: `extracted=${n}` }
    },
    goldenResponse: { content: '102000' },
  },
  {
    id: 'reason-12-modular-cycle',
    category: 'reasoning',
    prompt:
      'A health probe runs every 45 seconds starting at 00:00:00, and a catalog sync runs every 120 seconds starting at 00:00:00. After t = 0, how many seconds pass until both run at the exact same second again? End with `ANSWER: <integer>`.',
    maxTokens: 450,
    verify: ({ content }) => {
      // lcm(45, 120) = 360
      const n = extractFinalAnswerNumber(content)
      return { pass: n === 360, detail: `extracted=${n}` }
    },
    goldenResponse: { content: 'lcm(45, 120) = 360' },
  },
]
