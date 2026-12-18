import test from 'node:test'
import assert from 'node:assert/strict'
import { Script, runInNewContext } from 'node:vm'

delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_KEY
process.env.SHIPYARD_SELF_SERVE_KEYS = 'on'
process.env.SHIPYARD_SELF_SERVE_DAILY_CAP_USD = '7'
process.env.SHIPYARD_API_KEYS = 'sk-page-test'
const { default: app } = await import('../app.ts')
const { pickModels, MAX_PLAYGROUND_MODELS } = await import('../examples/chat-portal/public/src/playground-core.js')

test('public tools and guides share navigation and a served stylesheet', async () => {
  const css = await app.request('/inference.css')
  assert.match(css.headers.get('content-type') ?? '', /text\/css/)
  for (const route of ['/models', '/pricing', '/playground', '/docs', '/integrations',
    '/keys', '/connect', '/me', '/dashboard/', '/login', '/manifesto', '/advertise']) {
    const response = await app.request(route)
    assert.equal(response.status, 200, route)
    const html = await response.text()
    assert.equal(html.match(/<nav aria-label="Main">/g)?.length, 1, route)
    assert.ok(html.includes('href="/inference.css"'), route)
    const nav = html.match(/<nav aria-label="Main">([\s\S]*?)<\/nav>/)?.[1] ?? ''
    assert.deepEqual([...nav.matchAll(/href="([^"]+)"/g)].map(m => m[1]),
      ['/models', '/playground', '/docs', '/dashboard/', '/login'])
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
  const picker = { hidden: true }
  const sync = runInNewContext(html.slice(html.indexOf('const options=Array.from'), html.indexOf('function mode(auto)')) + '\nsyncSelection', {
    document: { querySelectorAll: () => controls },
    $: (selector: string) => selector === '#run' ? run : selector === '#picker' ? picker : selector === '#warn' ? warn : {},
    previewButton: {},
    pickModels, MAX_PLAYGROUND_MODELS,
  })
  sync()
  assert.equal(run.textContent, 'Run 1 paid request')
  picker.hidden = false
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

test('legacy comparison and quickstart links lead to the consolidated pages', async () => {
  for (const [route, target] of [['/compare', '/models#compare'], ['/docs/quickstart', '/docs#quickstart']]) {
    const response = await app.request(route!)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), target)
  }
  const html = async (path: string) => (await app.request(path)).text()
  assert.equal(await html('/pricing'), await html('/models'))
  assert.equal(await html('/integrations'), await html('/docs'))
  const docs = await html('/docs')
  for (const example of ['from openai import OpenAI', 'import OpenAI from', 'Bearer $SHIPYARD_API_KEY', 'id="cursor"', 'id="claude-code"']) {
    assert.ok(docs.includes(example), example)
  }
})

test('the dashboard uses the enforced daily project cap, separate from rolling usage', async () => {
  const issued = await app.request('/api/keys', { method: 'POST', body: '{}' })
  assert.equal(issued.status, 200)
  const { key } = await issued.json() as { key: string }
  const headers = { authorization: 'Bearer ' + key }
  const daily = await app.request('/api/me?limits=1', { headers })
  assert.equal(daily.status, 200)
  assert.deepEqual((await daily.json() as { daily: unknown }).daily, { capUsd: 7, spentUsd: 0 })
  const normal = await app.request('/api/me', { headers })
  assert.equal(Object.hasOwn(await normal.json() as object, 'daily'), false)
  assert.equal((await app.request('/api/me?limits=1')).status, 401)
})

test('dashboard suggestions diversify model families while retaining the cheapest alias', async () => {
  const html = await (await app.request('/dashboard/')).text()
  const start = html.indexOf('function suggestions(rows)')
  const end = html.indexOf('const routes=', start)
  const rows = ['a/gpt-4o-mini','gpt-4o-mini','gpt-4.1-mini','b/gemini-3','c/claude-haiku-20251001','claude-haiku','deepseek-v3']
    .map(id => ({id}))
  const suggest = runInNewContext(html.slice(start, end) + 'suggestions')
  assert.deepEqual(Array.from(suggest(rows)), [rows[0],rows[3],rows[4],rows[6]])
  assert.deepEqual(Array.from(suggest(rows.slice(0,3))), [rows[0],rows[2]])
})
