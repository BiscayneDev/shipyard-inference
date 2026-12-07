import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setRequestLookupOperatorTokens } from '../src/gateway/requests.js'
// app.ts imports the setter through dist (its compiled-SDK import style); the
// module-level token set lives per-instance, so the reset in `finally` must
// cover BOTH instances or sibling tests could inherit operator tokens.
import { setRequestLookupOperatorTokens as resetDistOperatorTokens } from '../dist/gateway/requests.js'

// B.2 app wiring: app.ts must pass its production operator tokens (the same
// OPERATOR_TOKENS the operator console mount uses) into the request-lookup
// module, so `GET /v1/requests/:id` accepts a real operator bearer in the
// deployed appliance — not only in request-lookup.test.ts's hand-wired gateway.
// The combined app is imported AFTER the env vars it reads at module load.
process.env.SHIPYARD_API_KEYS = 'sk-wiring-test'
process.env.SHIPYARD_OPERATOR_TOKEN = 'op-wiring-test'
const { default: app } = await import('../app.ts')

const AUTH = { authorization: 'Bearer sk-wiring-test', 'content-type': 'application/json' }

test('app wiring: an operator token can cross-owner-lookup retained requests', async () => {
  try {
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({
        model: 'shipyard-standard',
        messages: [{ role: 'user', content: 'WIRING-PROBE ::8d51f2:: retained-metadata' }],
      }),
    })
    assert.equal(res.status, 200)
    const completion = (await res.json()) as { id: string; model: string }

    const lookup = await app.request(`/v1/requests/${completion.id}`, {
      headers: { authorization: 'Bearer op-wiring-test' },
    })
    assert.equal(lookup.status, 200)
    const record = (await lookup.json()) as Record<string, unknown>
    assert.equal(record.model, completion.model)
    // ZDR: metadata only — the prompt content never appears in the record.
    assert.ok(!JSON.stringify(record).includes('WIRING-PROBE'))
  } finally {
    // Reset the module-level operator set so sibling tests never inherit tokens.
    setRequestLookupOperatorTokens([])
    resetDistOperatorTokens([])
  }
})

test('app wiring: after reset the operator path is closed, never fail-open', async () => {
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: AUTH,
    body: JSON.stringify({ model: 'shipyard-standard', messages: [{ role: 'user', content: 'reset probe' }] }),
  })
  assert.equal(res.status, 200)
  const completion = (await res.json()) as { id: string }
  const lookup = await app.request(`/v1/requests/${completion.id}`, {
    headers: { authorization: 'Bearer op-wiring-test' },
  })
  assert.equal(lookup.status, 401)
})
