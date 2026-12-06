import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CATALOG,
  CATALOG_PRICE_VERSION,
  CATALOG_PRICE_VERSION_HISTORY,
  SOURCED_CLOUD_MODELS,
  DIRECT_ANTHROPIC_MODELS,
  DIRECT_OPENAI_MODELS,
  defaultZdrForRoute,
  findCatalogRow,
  type SourcedModelRow,
} from '../src/catalog/models.js'
import { NOUS_GENERATED_PRICING } from '../src/catalog/nous.generated.js'
import { HOPSCOTCH_MODELS } from '../src/providers/hopscotch.js'
import { LYBER_MODELS } from '../src/providers/lyber.js'
import { DEFAULT_PRICING } from '../src/router/pricing.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MAX_STALE_DAYS = 45
const DAY_MS = 86_400_000

export function validateCatalogRows(
  rows: readonly SourcedModelRow[],
  nowMs = Date.now(),
): string[] {
  const errors: string[] = []

  const knownVersions = new Set(CATALOG_PRICE_VERSION_HISTORY.map((h) => h.version))
  if (
    CATALOG_PRICE_VERSION_HISTORY.length === 0 ||
    CATALOG_PRICE_VERSION_HISTORY[CATALOG_PRICE_VERSION_HISTORY.length - 1]?.version !==
      CATALOG_PRICE_VERSION
  ) {
    errors.push('CATALOG_PRICE_VERSION must equal the latest entry in CATALOG_PRICE_VERSION_HISTORY')
  }

  for (const row of rows) {
    if (row.price_version && !knownVersions.has(row.price_version)) {
      errors.push(`row ${row.route}:${row.id} cites unknown price_version '${row.price_version}'`)
    }
    if (row.route === 'lyber') {
      if (!row.pinOnly) errors.push(`lyber row ${row.id} MUST set pinOnly: true`)
      if (!row.uncensored) errors.push(`lyber row ${row.id} MUST set uncensored: true`)
    }
    if (!row.source_url || !/^https?:\/\/.+/.test(row.source_url)) {
      errors.push(`row ${row.route}:${row.id} lacks a valid https source_url`)
    }
    if (!row.checked_at || !/^\d{4}-\d{2}-\d{2}$/.test(row.checked_at)) {
      errors.push(`row ${row.route}:${row.id} lacks an ISO YYYY-MM-DD checked_at date`)
    } else {
      const checkedMs = Date.parse(`${row.checked_at}T00:00:00Z`)
      if (!Number.isFinite(checkedMs)) {
        errors.push(`row ${row.route}:${row.id} has unparseable checked_at '${row.checked_at}'`)
      } else if (nowMs - checkedMs > MAX_STALE_DAYS * DAY_MS) {
        const ageDays = Math.floor((nowMs - checkedMs) / DAY_MS)
        errors.push(`row ${row.route}:${row.id} checked_at ${row.checked_at} is ${ageDays}d old (> ${MAX_STALE_DAYS}d)`)
      }
    }
  }

  // Two ids for the same canonical model (on equivalent pass-through routes) must agree on price.
  const byCanonical = new Map<string, SourcedModelRow>()
  for (const row of rows) {
    const prev = byCanonical.get(row.canonicalModel)
    if (!prev) {
      byCanonical.set(row.canonicalModel, row)
      continue
    }
    if (
      prev.inputCostPerMTok !== row.inputCostPerMTok ||
      prev.outputCostPerMTok !== row.outputCostPerMTok ||
      prev.cacheReadCostPerMTok !== row.cacheReadCostPerMTok
    ) {
      errors.push(
        `canonical model '${row.canonicalModel}' disagrees across ids (${prev.id} $${prev.inputCostPerMTok}/$${prev.outputCostPerMTok} vs ${row.id} $${row.inputCostPerMTok}/$${row.outputCostPerMTok})`,
      )
    }
  }

  // Bidirectional alias check: if A lists B as an alias, B must exist and match A's metered rate.
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const row of rows) {
    for (const alias of row.aliases) {
      const target = byId.get(alias)
      if (!target) {
        errors.push(`row ${row.id} declares missing alias '${alias}'`)
        continue
      }
      if (
        target.inputCostPerMTok !== row.inputCostPerMTok ||
        target.outputCostPerMTok !== row.outputCostPerMTok
      ) {
        errors.push(
          `alias price drift between '${row.id}' ($${row.inputCostPerMTok}/$${row.outputCostPerMTok}) and '${alias}' ($${target.inputCostPerMTok}/$${target.outputCostPerMTok})`,
        )
      }
    }
  }

  return errors
}

function parseDollarCell(cell: string): number | null {
  const m = /\$([\d.]+)/.exec(cell)
  return m ? Number(m[1]) : null
}

/** Validate markdown pricing tables in `pricing.md` and `compare.md` against the catalog. */
export function validatePricingMarkdown(pricingMd: string, compareMd: string): string[] {
  const errors: string[] = []

  if (!pricingMd.includes(CATALOG_PRICE_VERSION)) {
    errors.push(`pricing.md must cite current CATALOG_PRICE_VERSION '${CATALOG_PRICE_VERSION}'`)
  }
  if (!compareMd.includes(CATALOG_PRICE_VERSION)) {
    errors.push(`compare.md must cite current CATALOG_PRICE_VERSION '${CATALOG_PRICE_VERSION}'`)
  }

  // 1. Parse pricing.md table rows: | `model` | route | tier | $in | $out | $cache | vendor | ctx | source | checked | zdr |
  const pricingLines = pricingMd.split('\n').filter((l) => l.trim().startsWith('| `'))
  if (pricingLines.length === 0) {
    errors.push('pricing.md contains no backtick-quoted model rows')
  }
  for (const line of pricingLines) {
    const cols = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim())
    const modelMatch = /^`([^`]+)`/.exec(cols[0] ?? '')
    if (!modelMatch) continue
    const modelId = modelMatch[1]!
    const route = cols[1] as SourcedModelRow['route']
    const tier = cols[2]
    const inp = parseDollarCell(cols[3] ?? '')
    const out = parseDollarCell(cols[4] ?? '')
    const cache = parseDollarCell(cols[5] ?? '')
    const sourceCol = cols[8] ?? ''
    const checkedCol = cols[9] ?? ''
    const zdrCol = cols[10] ?? ''

    const cat = findCatalogRow(modelId, route)
    if (!cat) {
      errors.push(`pricing.md row '${modelId}' (${route}) not found in SOURCED_CLOUD_MODELS`)
      continue
    }
    const expectedZdr = cat.zdr_status ?? defaultZdrForRoute(route, modelId).status
    if (zdrCol && zdrCol !== expectedZdr) {
      errors.push(`pricing.md ZDR drift for ${modelId} (${route}): doc='${zdrCol}' vs catalog='${expectedZdr}'`)
    }
    if (cat.tier !== tier) {
      errors.push(`pricing.md tier drift for ${modelId}: doc='${tier}' vs catalog='${cat.tier}'`)
    }
    if (inp === null || Math.abs(inp - cat.inputCostPerMTok) > 1e-9) {
      errors.push(`pricing.md input price drift for ${modelId} (${route}): doc=${inp} vs catalog=${cat.inputCostPerMTok}`)
    }
    if (out === null || Math.abs(out - cat.outputCostPerMTok) > 1e-9) {
      errors.push(`pricing.md output price drift for ${modelId} (${route}): doc=${out} vs catalog=${cat.outputCostPerMTok}`)
    }
    if (cat.cacheReadCostPerMTok !== null && (cache === null || Math.abs(cache - cat.cacheReadCostPerMTok) > 1e-9)) {
      errors.push(`pricing.md cache-read drift for ${modelId} (${route}): doc=${cache} vs catalog=${cat.cacheReadCostPerMTok}`)
    }
    if (!sourceCol.includes(cat.source_url)) {
      errors.push(`pricing.md source_url drift for ${modelId} (${route}): doc='${sourceCol}' vs catalog='${cat.source_url}'`)
    }
    if (checkedCol !== cat.checked_at) {
      errors.push(`pricing.md checked_at drift for ${modelId} (${route}): doc='${checkedCol}' vs catalog='${cat.checked_at}'`)
    }
  }

  // 2. Parse compare.md token-price table rows for Shipyard Inference rows.
  const compareLines = compareMd.split('\n').filter((l) => l.trim().startsWith('| Shipyard Inference'))
  if (compareLines.length === 0) {
    errors.push('compare.md contains no Shipyard Inference token-price rows')
  }
  for (const line of compareLines) {
    const cols = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim())
    const routeCol = cols[0] ?? ''
    const modelMatch = /`([^`]+)`/.exec(cols[1] ?? '')
    if (!modelMatch) continue
    const modelId = modelMatch[1]!
    const routeHint: SourcedModelRow['route'] | undefined = /nous/i.test(routeCol)
      ? 'nous'
      : modelId.includes('/')
        ? 'hopscotch'
        : 'anthropic'
    const inp = parseDollarCell(cols[2] ?? '')
    const out = parseDollarCell(cols[3] ?? '')
    const total = parseDollarCell(cols[4] ?? '')
    const cat = findCatalogRow(modelId, routeHint)
    if (!cat) {
      errors.push(`compare.md row '${modelId}' not found in SOURCED_CLOUD_MODELS`)
      continue
    }
    if (inp === null || Math.abs(inp - cat.inputCostPerMTok) > 1e-9) {
      errors.push(`compare.md input price drift for ${modelId}: doc=${inp} vs catalog=${cat.inputCostPerMTok}`)
    }
    if (out === null || Math.abs(out - cat.outputCostPerMTok) > 1e-9) {
      errors.push(`compare.md output price drift for ${modelId}: doc=${out} vs catalog=${cat.outputCostPerMTok}`)
    }
    const expectedTotal = cat.inputCostPerMTok + cat.outputCostPerMTok
    if (total === null || Math.abs(total - expectedTotal) > 1e-9) {
      errors.push(`compare.md 1M+1M total drift for ${modelId}: doc=${total} vs expected=${expectedTotal}`)
    }
  }

  return errors
}

test('every published catalog row has a valid source_url and fresh checked_at (<= 45 days)', () => {
  const errors = validateCatalogRows(SOURCED_CLOUD_MODELS)
  assert.deepEqual(errors, [])

  for (const [id, row] of Object.entries(NOUS_GENERATED_PRICING)) {
    assert.match(row.source_url, /^https:\/\//, `generated row ${id} has source_url`)
    const ageDays = (Date.now() - Date.parse(`${row.checked_at}T00:00:00Z`)) / DAY_MS
    assert.ok(ageDays <= MAX_STALE_DAYS, `generated row ${id} checked_at ${row.checked_at} <= 45d`)
  }

  for (const entry of CATALOG) {
    assert.match(entry.source_url, /^https:\/\//, `CATALOG entry ${entry.slug} has source_url`)
    const ageDays = (Date.now() - Date.parse(`${entry.checked_at}T00:00:00Z`)) / DAY_MS
    assert.ok(ageDays <= MAX_STALE_DAYS, `CATALOG entry ${entry.slug} checked_at <= 45d`)
  }
})

test('drift guard catches missing source, stale checked_at, and disagreeing alias ids', () => {
  const base = SOURCED_CLOUD_MODELS[0]!
  const missingSource = validateCatalogRows([{ ...base, source_url: '' }])
  assert.ok(missingSource.some((e) => e.includes('source_url')))

  const staleDate = validateCatalogRows(
    [{ ...base, checked_at: '2026-01-01' }],
    Date.parse('2026-11-28T00:00:00Z'),
  )
  assert.ok(staleDate.some((e) => e.includes('> 45d')))

  const disagreeingIds = validateCatalogRows([
    base,
    { ...base, id: 'claude-haiku-4-5-other', route: 'hopscotch', inputCostPerMTok: 0.8 },
  ])
  assert.ok(disagreeingIds.some((e) => e.includes('disagrees across ids')))
})

test('routing configs (hopscotch, direct anthropic/openai, DEFAULT_PRICING) match catalog exactly', () => {
  for (const m of HOPSCOTCH_MODELS) {
    const cat = findCatalogRow(m.model, 'hopscotch')
    assert.ok(cat, `hopscotch model ${m.model} exists in catalog`)
    assert.equal(m.inputCostPerMTok, cat.inputCostPerMTok)
    assert.equal(m.outputCostPerMTok, cat.outputCostPerMTok)
    assert.equal(m.contextWindow, cat.contextWindow)
  }
  for (const m of DIRECT_ANTHROPIC_MODELS) {
    const cat = findCatalogRow(m.model, 'anthropic')
    assert.ok(cat)
    assert.equal(m.inputCostPerMTok, cat.inputCostPerMTok)
    assert.equal(m.outputCostPerMTok, cat.outputCostPerMTok)
  }
  for (const m of DIRECT_OPENAI_MODELS) {
    const cat = findCatalogRow(m.model, 'openai')
    assert.ok(cat)
    assert.equal(m.inputCostPerMTok, cat.inputCostPerMTok)
    assert.equal(m.outputCostPerMTok, cat.outputCostPerMTok)
  }
  for (const m of LYBER_MODELS) {
    const cat = findCatalogRow(m.model, 'lyber')
    assert.ok(cat, `lyber model ${m.model} exists in catalog`)
    assert.equal(m.inputCostPerMTok, cat.inputCostPerMTok)
    assert.equal(m.outputCostPerMTok, cat.outputCostPerMTok)
    assert.equal(m.pinOnly, true)
    assert.equal(m.uncensored, true)
  }
  for (const row of SOURCED_CLOUD_MODELS) {
    // Same-id rows across pass-through routes share identical prices, so DEFAULT_PRICING[row.id] matches.
    const def = DEFAULT_PRICING[row.id]
    assert.ok(def, `${row.id} in DEFAULT_PRICING`)
    assert.equal(def.inputCostPerMTok, row.inputCostPerMTok)
    assert.equal(def.outputCostPerMTok, row.outputCostPerMTok)
  }
})

test('published markdown tables (pricing.md, compare.md, agent-docs.generated.ts) match the catalog', async () => {
  const pricingMd = readFileSync(join(ROOT, 'public/agent-docs/pricing.md'), 'utf8')
  const compareMd = readFileSync(join(ROOT, 'public/agent-docs/compare.md'), 'utf8')
  assert.deepEqual(validatePricingMarkdown(pricingMd, compareMd), [])

  // Temporarily editing one price in markdown must fail validation.
  const tampered = pricingMd.replace('$1.00 | $5.00', '$0.99 | $5.00')
  assert.ok(validatePricingMarkdown(tampered, compareMd).length > 0, 'tampering a doc price trips the guard')

  // Generated agent-docs bundle must stay in sync with public/agent-docs/*.md.
  const { AGENT_DOCS } = await import('../agent-docs.generated.ts')
  assert.equal(AGENT_DOCS['/pricing.md']?.body, pricingMd, 'agent-docs.generated.ts /pricing.md in sync')
  assert.equal(AGENT_DOCS['/compare.md']?.body, compareMd, 'agent-docs.generated.ts /compare.md in sync')
})

test('no hand-typed per-token prices exist in src/, app.ts, README.md, or examples/ outside the catalog', () => {
  const allowFiles = new Set([
    'src/catalog/models.ts',
    'src/catalog/nous.generated.ts',
    'src/providers/venice-catalog.ts', // per-generation video, all token rates are literal 0
  ])
  const walk = (dir: string, acc: string[] = []): string[] => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist' || entry === '.git' || entry === '.vercel') continue
      const full = join(dir, entry)
      const st = statSync(full)
      if (st.isDirectory()) walk(full, acc)
      else if (/\.(ts|mts|mjs|md)$/.test(entry)) acc.push(full)
    }
    return acc
  }

  const targets = [
    join(ROOT, 'app.ts'),
    join(ROOT, 'README.md'),
    ...walk(join(ROOT, 'src')),
    ...walk(join(ROOT, 'examples')),
  ]

  // Match `inputCostPerMTok: <positive number>` or `outputCostPerMTok: <positive number>`
  const positiveTokenPriceLiteral = /\b(?:inputCostPerMTok|outputCostPerMTok)\s*:\s*(?!0\b)(\d+(?:\.\d+)?)/g
  const violations: string[] = []
  for (const file of targets) {
    const rel = relative(ROOT, file)
    if (allowFiles.has(rel)) continue
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(positiveTokenPriceLiteral)) {
      violations.push(`${rel}: ${m[0]}`)
    }
  }
  assert.deepEqual(violations, [], `Hand-typed per-token prices found outside src/catalog: ${violations.join(', ')}`)
})
