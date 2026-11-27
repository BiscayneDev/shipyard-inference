import { test } from 'node:test'
import assert from 'node:assert/strict'

// E.2 — /pricing carries a settlement-fee comparison: Shipyard's x402 rail
// (list price per token + one on-chain channel settle) vs hosted routers
// charging a platform percentage on the credits you buy (OpenRouter's public
// 5.5% Standard / 8% Business as the example). Copy + table only — no code
// features — and the model cost in the worked example comes ONLY from the
// routed candidates the rates table is rendered from, never hardcoded.
process.env.SHIPYARD_API_KEYS = 'sk-fee-test'
const { default: app, feeComparisonSectionForTest } = await import('../app.ts')

const pricing = async (): Promise<string> => {
  const res = await app.request('/pricing')
  assert.equal(res.status, 200)
  return await res.text()
}

test('/pricing renders the settlement fee comparison alongside the live rates', async () => {
  const html = await pricing()
  assert.ok(/settlement fee/i.test(html), 'fee-comparison section present')
  assert.ok(html.includes('x402'), 'names the x402 rail')
  assert.ok(/on-chain/i.test(html) && /channel/i.test(html), 'states the channel settle story (draw down off-chain, settle on close)')
  assert.ok(html.includes('OpenRouter'), 'cites the hosted-router example by name')
  assert.ok(html.includes('5.5%') && html.includes('8%'), 'quotes the public platform-fee percentages')
})

test('the worked example prices are derived from the routed rates table, not hardcoded', async () => {
  const html = await pricing()
  // The fees table references exactly one model whose per-1M rates appear in
  // the Routed model rates table above it.
  const rates = new Map<string, { inp: number; out: number }>()
  for (const m of html.matchAll(
    /<td class="mono">([a-z0-9./-]+)<\/td><td><span class="tier">[^<]*<\/span><\/td><td class="mono">\$([\d.]+)<\/td><td class="mono">\$([\d.]+)<\/td>/g,
  )) {
    rates.set(m[1], { inp: Number(m[2]), out: Number(m[3]) })
  }
  assert.ok(rates.size > 0, 'routed rates table parsed from the page')
  // The fee example's cost figure equals the cheapest routed model's 1M-in/1M-out
  // list cost, recomputed live (in + out) — proof it is not a hardcoded number.
  const feeExample = html.match(/1M tokens in \+ 1M out[^$]*\$([\d.]+)/)
  assert.ok(feeExample, 'worked example with a dollar figure present')
  const cheapest = [...rates.values()].filter((r) => r.inp + r.out > 0).sort((a, b) => a.inp + a.out - (b.inp + b.out))[0]
  assert.equal(Number(feeExample![1]), Number((cheapest.inp + cheapest.out).toFixed(2)))
  // And the name in the fee example is a model from the rates table itself.
  const feeStart = html.indexOf('Settlement fee')
  const feeEnd = html.indexOf('<div class="card">', feeStart)
  const feeHtml = html.slice(feeStart, feeEnd > feeStart ? feeEnd : undefined)
  const named = [...feeHtml.matchAll(/<code[^>]*>([a-z0-9./-]+)<\/code>/g)].map((m) => m[1])
  assert.ok(
    named.length === 0 || named.every((n) => rates.has(n)),
    'fee example only names models from the routed candidates',
  )
})

test('fee comparison unpriced fallback: no paid models routed → sane copy, zero NaN/undefined', () => {
  // Only free (zero-cost) models routed — there is no list price to work an
  // example from. The section must degrade to plain words, never leak
  // NaN/$undefined into the page copy.
  const unpriced = [
    { model: 'local-a', tier: 'economy', in: 0, out: 0, ctx: 128_000 },
    { model: 'local-b', tier: 'standard', in: 0, out: 0, ctx: 200_000 },
  ]
  const html = feeComparisonSectionForTest(unpriced)
  assert.ok(html.includes('no paid models routed'), 'the empty state is explained in words')
  assert.ok(/NaN|undefined/.test(html) === false, 'no NaN or undefined leaks into the HTML')
  assert.ok(html.includes('Shipyard Inference') && html.includes('OpenRouter'), 'the fee table itself still renders')
})
