import { test } from 'node:test'
import assert from 'node:assert/strict'

// C.2 — the /dashboard server template must render per-surface usage with
// direction deltas from GET /api/account/me/usage ("agent $148 · ↑61%"). Rows are
// built at request time (never a page const) by the usageRows builder the
// page ships; this test imports the combined app and drives it in-process.
process.env.SHIPYARD_API_KEYS = 'sk-dash-card-test'
process.env.SHIPYARD_OPERATOR_TOKEN = 'op-dash-card-test'
const { default: app } = await import('../app.ts')

async function dashboardHtml(path: string): Promise<string> {
  const res = await app.request(path)
  assert.equal(res.status, 200, `${path} should be served by the app-level route`)
  return await res.text()
}

/** Pull the self-contained usageRows builder out of the served page and eval it. */
function usageRowsFn(html: string): (surfaces: unknown) => string {
  const m = html.match(/function usageRows\(([\s\S]*?)\n\}/)
  assert.ok(m, 'served HTML must contain the usageRows row builder')
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
  return new Function(`return (${m[0]})`)() as (surfaces: unknown) => string
}

test('/dashboard and /dashboard/ serve the usage card markup built per request', async () => {
  for (const path of ['/dashboard', '/dashboard/']) {
    const html = await dashboardHtml(path)
    assert.ok(html.includes('id="usage"'), 'usage rows container present')
    assert.ok(html.includes("request('me/usage?window='"), 'card fetches the usage rollup endpoint')
    assert.ok(html.includes('usage-window'), 'window label element present')
    assert.ok(html.includes('function usageRows'), 'row builder shipped with the page')
  }
})

test('usageRows: direction arrows, window deltas, and zero-request rows hidden', async () => {
  const html = await dashboardHtml('/dashboard/')
  const usageRows = usageRowsFn(html)

  const rows = usageRows([
    { surface: 'research', requests: 2, inputTokens: 200, outputTokens: 20, spentUsd: 3.22, deltaPct: 61, direction: 'up' },
    { surface: 'agent', requests: 9, inputTokens: 2_400_000, outputTokens: 100_000, spentUsd: 148, deltaPct: 61, direction: 'up' },
    { surface: 'background', requests: 1, inputTokens: 10, outputTokens: 0, spentUsd: 0.25, deltaPct: -100, direction: 'down' },
    { surface: 'chat', requests: 1, inputTokens: 10, outputTokens: 2, spentUsd: 0.5, deltaPct: null, direction: null },
    { surface: 'idle', requests: 0, inputTokens: 0, outputTokens: 0, spentUsd: 0, deltaPct: null, direction: null },
  ]) as string

  assert.ok(rows.includes('max="151.97" value="148"'), 'chart shows share of spend based on nonempty rows')
  assert.ok(rows.includes('agent'), 'top surface present')
  assert.ok(rows.includes('$148.00'), 'spent rendered from spentUsd')
  assert.ok(rows.includes('↑61%'), 'up direction arrow with delta')
  assert.ok(rows.includes('↓100%'), 'down direction arrow with delta')
  assert.ok(rows.includes('research'), 'surfaces sorted/kept by spend')
  // Zero-request rows never render.
  assert.ok(!rows.includes('idle'), 'row with 0 requests hidden')
  // No previous-window activity → no arrow, just spend.
  assert.ok(!rows.includes('chat ↑') && !rows.includes('chat ↓'), 'null delta renders no arrow')
  // Biggest spend first.
  assert.ok(rows.indexOf('agent') < rows.indexOf('research'), 'top surface listed first')
})

test('page ships no pre-rendered usage rows and renders purely per request', async () => {
  const html = await dashboardHtml('/dashboard/')
  assert.ok(!/\d+\.\d\d/.test(html.match(/id="usage"[\s\S]*?<\/div>\s*<p/)?.[0] ?? ''), 'no hardcoded demo rows in the server template')
  const html2 = await dashboardHtml('/dashboard/')
  assert.equal(html, html2, 'per-request function renders deterministically without seeded data')
})

test('usageRows: surface labels are HTML-escaped (defense in depth — enum bound holds upstream)', async () => {
  const html = await dashboardHtml('/dashboard/')
  const usageRows = usageRowsFn(html)
  const out = usageRows([
    { surface: 'agent<script>', requests: 3, inputTokens: 10, outputTokens: 20, spentUsd: 1.5, deltaPct: 5, direction: 'up' },
  ]) as string
  assert.ok(out.includes('<b>agent&lt;script&gt;</b>'), 'surface label rendered escaped')
  assert.ok(!out.includes('<script>'), 'raw markup never survives the builder')
})
