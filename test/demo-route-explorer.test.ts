import { test } from 'node:test'
import assert from 'node:assert/strict'

test('public web assets (/connect-pay-bundle.js, /upto-bundle.js, /playground-core.js, /favicon.svg) serve 200 without runtime fs misses', async () => {
  process.env.SHIPYARD_API_KEYS = 'test-key-alpha'
  const { default: app } = await import('../app.ts')

  for (const path of ['/connect-pay-bundle.js', '/upto-bundle.js', '/playground-core.js']) {
    const res = await app.request(path)
    assert.equal(res.status, 200, `${path} must return 200`)
    const body = await res.text()
    assert.ok(body.length > 500, `${path} must serve non-empty JS bundle`)
  }

  const fav = await app.request('/favicon.svg')
  assert.equal(fav.status, 200)
  assert.match(fav.headers.get('content-type') ?? '', /image\/svg\+xml/)
})

test('POST /api/demo/route previews auto-tier routing at $0 completion spend and enforces input bounds', async () => {
  process.env.SHIPYARD_API_KEYS = 'test-key-alpha'
  const { default: app } = await import('../app.ts')

  const bad = await app.request('/api/demo/route', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
    body: JSON.stringify({ prompt: '' }),
  })
  assert.equal(bad.status, 400)

  const ok = await app.request('/api/demo/route', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
    body: JSON.stringify({
      prompt: 'Summarize the breaking API changes in this 40-line TypeScript diff.',
      toolsAttached: true,
    }),
  })
  assert.equal(ok.status, 200)
  const payload = (await ok.json()) as {
    tier: string
    structural_tier: string
    tools_attached: boolean
    selected: { provider: string; model: string | null }
    comparison_1m_in_1m_out: { sonnet_list_usd: number }
  }
  assert.ok(['economy', 'standard', 'frontier'].includes(payload.tier))
  assert.equal(payload.tools_attached, true)
  assert.ok(payload.selected.provider.length > 0)
  assert.equal(payload.comparison_1m_in_1m_out.sonnet_list_usd, 18)

  const home = await app.request('/')
  assert.equal(home.status, 200)
  const html = await home.text()
  assert.match(html, /id="model"/)
  assert.ok(html.includes("fetch('/v1/models')"))
  assert.doesNotMatch(html, /All Sonnet|Simulated mix/)
  assert.ok(html.includes('/playground#route-preview'))
  assert.ok(!html.includes('/api/demo/route'))
  const playground = await (await app.request('/playground')).text()
  assert.ok(playground.includes('id="preview-form"'))
  assert.ok(playground.includes("fetch('/api/demo/route'"))
  for (const link of ['/dashboard/#keys', '/docs#integrations', '/docs', '/models', '/connect', '/playground', '/agents.md', '/openapi.json']) {
    assert.ok(html.includes('href="' + link + '"'), link)
  }
  assert.doesNotMatch(html, /\bjev\b/i)
})
