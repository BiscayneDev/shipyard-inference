import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runDeepHealthParityCheck } from '../src/gateway/health-parity.js'

test('runDeepHealthParityCheck reports ok=true when all four persistent store schemas match', async () => {
  const seenUrls: string[] = []
  const fetchImpl = (async (input: string | URL) => {
    seenUrls.push(String(input))
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch

  const report = await runDeepHealthParityCheck({
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'service-role-test',
    fetch: fetchImpl,
  })

  assert.equal(report.ok, true)
  assert.equal(seenUrls.length, 4)
  assert.ok(seenUrls.some((u) => u.includes('/rest/v1/shipyard_api_keys?') && u.includes('allowed_providers') && u.includes('allowed_models')))
  assert.ok(seenUrls.some((u) => u.includes('/rest/v1/telemetry_events?') && u.includes('select=at,source,kind,event&limit=0')))
  assert.ok(seenUrls.some((u) => u.includes('/rest/v1/shipyard_spend_windows?')))
  assert.ok(seenUrls.some((u) => u.includes('/rest/v1/shipyard_connection_budgets?')))
})

test('runDeepHealthParityCheck flags 42703 missing column on shipyard_api_keys without leaking secrets', async () => {
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input)
    if (url.includes('shipyard_api_keys')) {
      return new Response(
        JSON.stringify({ code: '42703', message: 'column shipyard_api_keys.allowed_providers does not exist' }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch

  const report = await runDeepHealthParityCheck({
    supabaseUrl: 'https://example.supabase.co',
    supabaseKey: 'service-role-test',
    fetch: fetchImpl,
  })

  assert.equal(report.ok, false)
  assert.equal(report.stores.apiKeys.ok, false)
  assert.equal(report.stores.apiKeys.errorCode, '42703')
  assert.equal(report.stores.telemetry.ok, true)
  assert.ok(!JSON.stringify(report).includes('service-role-test'))
})
