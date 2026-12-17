// Run after npm run build and npm run build:web. Offline, no RPC or wallet.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const modules = process.env.MPP_PROBE_NODE_MODULES
assert.ok(modules, 'Set MPP_PROBE_NODE_MODULES to the isolated SDK node_modules directory')
if (!process.argv[2]) {
  for (const mode of ['disabled', 'missing-store', 'enabled', 'metered']) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), mode], {
      env: { PATH: process.env.PATH, MPP_PROBE_NODE_MODULES: modules }, stdio: 'inherit', timeout: 60000,
    })
    assert.equal(result.status, 0, mode + ' failed')
  }
} else {
  const mode = process.argv[2]
  const metered = mode === 'metered'
  const sdk = createRequire(modules + '/probe.cjs')
  const discovery = sdk('mppx/discovery')
  let attempted = false
  globalThis.fetch = async (url, init) => {
    // The hosted app reads its campaign inventory on first request.
    if (String(url).split('?')[0] === 'https://db.invalid/rest/v1/shipyard_campaigns' &&
        (init?.method ?? 'GET') === 'GET') return Response.json([{ status: 'pending', campaign_id: 'fixture' }])
    attempted = true
    throw new Error('Unexpected external request')
  }
  Object.assign(process.env, {
    SHIPYARD_API_KEYS: 'fixture',
    SHIPYARD_OPERATOR_TOKEN: 'fixture',
    SHIPYARD_X402_TREASURY_WALLET: 'TreasuryMpp11111111111111111111111111111111',
    SHIPYARD_X402_PRICE_USDC: '0.001',
    SHIPYARD_SETTLE_NETWORK: 'devnet',
    ...(mode !== 'disabled' && { MPP_SECRET_KEY: randomBytes(32).toString('hex') }),
    ...(metered && {
      SHIPYARD_X402_SCHEME: 'upto',
      SHIPYARD_X402_PER_TOKEN_USDC: '0.000001',
      SHIPYARD_X402_OPERATOR_KEY: Array.from((await import('@solana/web3.js')).Keypair.generate().secretKey).join(','),
      SHIPYARD_MPP_PRICE_USDC: '0.000501',
    }),
    ...((mode === 'enabled' || metered) && { SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_KEY: 'fixture' }),
  })
  const { default: app } = await import('../app.ts')
  const spec = await (await app.request('/openapi.json')).json()
  assert.deepEqual(discovery.validate(spec).filter(x => x.severity === 'error'), [])
  for (const path of ['/v1/chat/completions', '/v1/messages', '/v1/responses']) {
    const offer = spec.paths[path].post['x-payment-info']?.offers[0]
    assert.equal(Boolean(offer), mode === 'enabled' || metered)
    if (metered) assert.ok(spec.paths[path].post.parameters.some(p => p.name === 'Accept-Payment'))
    const response = await app.request('https://inference.invalid' + path, { method: 'POST', headers: metered ? {'Accept-Payment':'solana/charge'} : {} })
    assert.equal(response.status, 402)
    assert.equal(response.headers.has('www-authenticate'), Boolean(offer))
    if (offer) {
      const { Challenge } = sdk('mppx')
      const challenge = Challenge.fromResponse(response)
      assert.ok(Challenge.verify(challenge, { secretKey: process.env.MPP_SECRET_KEY }))
      const request = sdk('@solana/mpp').charge.schema.request.parse(challenge.request)
      assert.equal(request.amount, offer.amount)
      assert.equal(request.recipient, offer.recipient)
      assert.equal(offer.amount, metered ? '501' : '1000')
      if (metered) assert.equal(response.headers.get('payment-required'), null)
      assert.equal(offer.recipient, process.env.SHIPYARD_X402_TREASURY_WALLET)
    }
  }
  assert.equal(attempted, false)
  console.log(mode, 'discovery verified')
}
