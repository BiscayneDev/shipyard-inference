import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'

process.env.SHIPYARD_API_KEYS = 'sk-setup-test'
process.env.SHIPYARD_SELF_SERVE_KEYS = 'off'
const { default: app } = await import('../app.ts')

test('Setup keeps existing key access available when self-serve is closed', async () => {
  const html = await (await app.request('/connect')).text()
  assert.match(html, /<body class="closed">/)
  assert.match(html, /class="ss" id="createKey"/)
  assert.match(html, /id="existingKey" type="password"/)
  assert.match(html, /id="walletConnect"/)
  assert.doesNotMatch(html, /[?&]key=/)
})

test('Choosing a goal renders the right configuration without authorizing a request', async () => {
  const html = await (await app.request('/connect')).text()
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  assert.ok(script)
  const fields = new Map<string, Record<string, unknown>>()
  function field(selector: string) {
    if (!fields.has(selector)) fields.set(selector, { addEventListener() {} })
    return fields.get(selector)!
  }
  const location = { origin: 'https://example.invalid', hash: '#agent' }
  const render = runInNewContext(script + '\nrenderGoal', {
    location, window: { addEventListener() {} },
    document: { querySelector: field, querySelectorAll: () => [] },
    fetch() { assert.fail('Selecting a goal should never send a request') },
  })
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
})
