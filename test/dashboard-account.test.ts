import test from 'node:test'
import assert from 'node:assert/strict'

process.env.SHIPYARD_SELF_SERVE_KEYS = 'off'
process.env.SHIPYARD_OPERATOR_TOKEN = 'op-dashboard-closed-test'
process.env.SHIPYARD_API_KEYS = 'sk-dashboard-closed-test'
const { default: app } = await import('../app.ts')

test('closed deployments keep account sign-in and all dashboard views under the old routes', async () => {
  for (const path of ['/dashboard/', '/dashboard', '/keys', '/me']) {
    const response = await app.request(path)
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /<body class="closed">/)
    assert.match(html, /href="\/login" data-signin>Sign in/)
    assert.doesNotMatch(html, /type="password"|Authorization(?!: Bearer \$SHIPYARD_API_KEY)|searchParams|sessionStorage|localStorage/)
    assert.ok(html.includes("'X-Shipyard-Site':'1'"))
    assert.ok(html.includes("'/api/account/')+path"))
    assert.ok(html.includes("request('me?limits=1')"))
    assert.ok(html.includes("request('keys','POST'"))
    assert.ok(html.includes('response.status===401||response.status===403'))
    assert.match(html, /<form id="another" class="card ss">/)
    for (const view of ['overview', 'keys', 'usage', 'billing']) {
      assert.ok(html.includes('href="#' + view + '"'))
      assert.ok(html.includes('data-view="' + view + '" hidden'))
    }
    assert.ok(!html.includes('/api/tender/claim'), 'paused claim action must not be offered')
  }
})

test('account tabs do not extend access to project data or reopen key creation', async () => {
  for (const path of ['/api/me', '/api/me/usage', '/api/dev/keys']) {
    assert.equal((await app.request(path)).status, 401, path)
  }
  assert.equal((await app.request('/api/keys', { method: 'POST' })).status, 403)
})
