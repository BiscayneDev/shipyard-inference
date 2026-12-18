import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'

process.env.SHIPYARD_API_KEYS = 'sk-setup-test'
process.env.SHIPYARD_SELF_SERVE_KEYS = 'off'
const { default: app } = await import('../app.ts')
const html = await (await app.request('/connect')).text()

test('Setup exposes account sign-in and separate wallet access without asking for pasted keys', () => {
  assert.match(html, /<body class="closed">/)
  assert.match(html, /class="ss" id="createKey" hidden/)
  assert.match(html, /href="\/login" data-signin/)
  assert.match(html, /id="walletConnect"/)
  assert.doesNotMatch(html, /existingKey|[?&]key=|\/api\/keys['"]/)
})

async function setup(session: number, closed = false, create = 200) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  assert.ok(script)
  const calls: string[] = []
  const fields = new Map<string, Record<string, unknown>>()
  function field(selector: string) {
    if (!fields.has(selector)) fields.set(selector, { addEventListener() {}, querySelectorAll: () => [] })
    return fields.get(selector)!
  }
  const location = { origin: 'https://example.invalid', hash: '#agent' }
  const render = runInNewContext(script + '\nrenderGoal', {
    location, window: { addEventListener() {} },
    document: { querySelector: field, querySelectorAll: () => [], body: { classList: { contains: () => closed } } },
    async fetch(url: string, options: RequestInit) {
      const headers = new Headers(options.headers)
      calls.push([options.method ?? 'GET', url, headers.get('X-Shipyard-Site')].join(' '))
      if (url === '/api/auth/session') return Response.json({ email: 'demo@example.com', projectId: 'p' }, { status: session })
      if (url === '/api/account/keys') return Response.json({ key: 'fixture' }, { status: create })
      throw new Error('Unexpected request')
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  const issue = field('#createKey').onclick as () => Promise<void>
  return { calls, render, field, location, issue }
}

test('Signed-out and closed deployments cannot issue project keys from Setup', async () => {
  for (const [session, closed] of [[401, false], [200, true]] as const) {
    const { field, calls, issue } = await setup(session, closed)
    assert.equal(field('#createKey').hidden, true)
    assert.equal(field('#setupSignin').hidden, session === 200)
    await issue()
    assert.deepEqual(calls, ['GET /api/auth/session 1'])
  }
})

test('Only explicit authenticated creation issues a masked key with no funding or paid test', async () => {
  const { field, calls, issue } = await setup(200)
  assert.equal(field('#createKey').hidden, false)
  await issue()
  assert.deepEqual(calls, ['GET /api/auth/session 1','POST /api/account/keys 1'])
  assert.equal(field('#keyval').value, 'fixture')
  assert.equal(field('#fundcard').hidden, true)
  assert.equal(field('#manageIssued').hidden, false)
  assert.match(html, /readonly type="password" class="key" id="keyval"/)
})

test('An expired account session offers sign-in instead of falling back to anonymous creation', async () => {
  const { field, calls, issue } = await setup(200, false, 401)
  await issue()
  assert.equal(field('#setupSignin').hidden, false)
  assert.equal(field('#createKey').hidden, true)
  assert.equal(field('#keyval').value, undefined)
  assert.deepEqual(calls, ['GET /api/auth/session 1','POST /api/account/keys 1'])
})

test('Choosing a goal only changes setup instructions', async () => {
  const { field, calls, render, location } = await setup(401)
  assert.match(String(field('#snippet').textContent), /OPENAI_BASE_URL="https:\/\/example.invalid\/v1"/)
  location.hash = '#coding'
  field('#tool').value = 'Cursor'
  render()
  assert.equal(field('#snippet').textContent, location.origin + '/v1')
  location.hash = '#explore'
  render()
  assert.equal(field('#explorer').hidden, false)
  assert.equal(field('#configure').hidden, true)
  location.hash = '#app'
  render()
  assert.match(String(field('#snippet').textContent), /model="auto"/)
  assert.equal(field('#configure').hidden, false)
  assert.deepEqual(calls, ['GET /api/auth/session 1'])
})
