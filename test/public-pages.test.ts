import test from 'node:test'
import assert from 'node:assert/strict'
import { Script, runInNewContext } from 'node:vm'

process.env.SHIPYARD_API_KEYS = 'sk-page-test'
const { default: app } = await import('../app.ts')
const { pickModels, MAX_PLAYGROUND_MODELS } = await import('../examples/chat-portal/public/src/playground-core.js')

test('public tools and guides share navigation and a served stylesheet', async () => {
  const css = await app.request('/inference.css')
  assert.match(css.headers.get('content-type') ?? '', /text\/css/)
  for (const route of ['/pricing', '/playground', '/docs', '/docs/quickstart', '/compare', '/integrations',
    '/keys', '/connect', '/me', '/dashboard/', '/login', '/manifesto', '/advertise']) {
    const response = await app.request(route)
    assert.equal(response.status, 200, route)
    const html = await response.text()
    assert.equal(html.match(/<nav aria-label="Main">/g)?.length, 1, route)
    assert.ok(html.includes('href="/inference.css"'), route)
    for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      assert.doesNotThrow(() => new Script(script!), route)
    }
  }
})

test('Playground keeps the first three choices even when an earlier row is clicked last', async () => {
  const html = await (await app.request('/playground')).text()
  const controls = ['a','b','c','d'].map(value => ({ value, checked: false }))
  const run = { disabled: false, textContent: '' }
  const warn = { textContent: '' }
  const sync = runInNewContext(html.slice(html.indexOf('const options=Array.from'), html.indexOf('async function run()')) + '\nsyncSelection', {
    document: { querySelectorAll: () => controls },
    $: (selector: string) => selector === '#run' ? run : warn,
    pickModels, MAX_PLAYGROUND_MODELS,
  })
  sync()
  assert.equal(run.disabled, true)
  for (const i of [3,2,1,0]) {
    controls[i]!.checked = true
    sync()
  }
  assert.deepEqual(controls.map(c => c.checked), [false,true,true,true])
  assert.equal(run.disabled, false)
  assert.match(run.textContent, /3 paid requests/)
  assert.match(warn.textContent, /not selected: a/)
})
