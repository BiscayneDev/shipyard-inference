import test from 'node:test'
import assert from 'node:assert/strict'

process.env.SHIPYARD_SELF_SERVE_KEYS = 'off'
process.env.SHIPYARD_OPERATOR_TOKEN = 'op-dashboard-closed-test'
process.env.SHIPYARD_API_KEYS = 'sk-dashboard-closed-test'
const { default: app } = await import('../app.ts')

test('closed deployments keep one key gate and all dashboard views under the old routes', async () => {
  for (const path of ['/dashboard/', '/dashboard', '/keys', '/me']) {
    const response = await app.request(path)
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /<body class="closed">/)
    assert.equal(html.match(/type="password"/g)?.length, 1)
    assert.match(html, /<form class="card ss" id="first">/)
    assert.match(html, /<form id="another" class="card ss">/)
    for (const view of ['overview', 'keys', 'usage', 'billing']) {
      assert.ok(html.includes('href="#' + view + '"'))
      assert.ok(html.includes('data-view="' + view + '" hidden'))
    }
    assert.ok(!html.includes('/api/tender/claim'), 'paused claim action must not be offered')
    assert.ok(!html.includes('sessionStorage.setItem'), 'a pasted key stays in memory')
  }
})

test('account tabs do not extend access to project data or reopen key creation', async () => {
  for (const path of ['/api/me', '/api/me/usage', '/api/dev/keys']) {
    assert.equal((await app.request(path)).status, 401, path)
  }
  assert.equal((await app.request('/api/keys', { method: 'POST' })).status, 403)
})
