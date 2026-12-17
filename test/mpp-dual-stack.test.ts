import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Keypair } from '@solana/web3.js'
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@x402/core/http'
import {
  buildMppChallenge,
  buildMppOpenApiPaymentInfo,
  canonicalJson,
  computeMppChallengeId,
  formatMppReceipt,
  hasMppPaymentScheme,
  parseMppCredentialFromHeaders,
  verifyMppChallengeId,
  verifyMppCredentialForX402,
} from '../src/gateway/mpp.js'
import { createGatewayApp } from '../src/gateway/server.js'
import { MemoryApiKeyStore } from '../src/gateway/keys.js'
import type { X402Config } from '../src/gateway/x402.js'
import { candidate, mockProvider, model } from './helpers.js'

// Optional SDK probes use an isolated dependency tree, never a user-specific path.
const modules = process.env.MPP_PROBE_NODE_MODULES
const interop = modules ? test : test.skip
const probeRequire = modules ? createRequire(modules + '/probe.cjs') : undefined
const mppx = probeRequire?.('mppx') as {
  Challenge: {
    deserialize: (header: string) => Record<string, unknown>
    deserializeList: (header: string) => Array<Record<string, unknown>>
    serialize: (challenge: Record<string, unknown>) => string
    verify: (challenge: Record<string, unknown>, opts: { secretKey: string }) => boolean
    fromResponse: (response: Response) => Record<string, unknown>
  }
  Credential: {
    serialize: (cred: { challenge: Record<string, unknown>; payload: Record<string, unknown>; source?: string }) => string
    deserialize: (header: string) => { challenge: Record<string, unknown>; payload: Record<string, unknown> }
    fromRequest: (req: Request, opts?: { header?: string }) => { challenge: Record<string, unknown>; payload: Record<string, unknown> }
  }
  Receipt: {
    deserialize: (encoded: string) => { method: string; status: string; timestamp: string; reference: string; challengeId?: string }
    fromResponse: (response: Response) => { method: string; status: string; timestamp: string; reference: string }
  }
}
const mppxDiscovery = probeRequire?.('mppx/discovery') as {
  validate: (doc: unknown) => Array<{ message: string; path: string; severity: 'error' | 'warning' }>
  listOperations: (doc: unknown) => Array<{ method: string; path: string; offers: Array<Record<string, unknown>> }>
}
const solanaMpp = probeRequire?.('@solana/mpp') as {
  charge: {
    name: string
    intent: string
    schema: {
      request: { parse: (v: unknown) => Record<string, unknown> }
      credential: { payload: { parse: (v: unknown) => Record<string, unknown> } }
    }
  }
}

const TREASURY = 'TreasuryMpp11111111111111111111111111111111'
const PAYER = 'PayerMpp11111111111111111111111111111111111'
const USDC_DEVNET = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
const USDC_MAINNET = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const TEST_SECRET = 'mpp-test-hmac-secret-at-least-32-bytes-long!!'

process.env.MPP_SECRET_KEY = TEST_SECRET
delete process.env.MPP_REALM
let txCounter = 0
function nextSignedTxBase64(tag = 'mpp'): string {
  txCounter += 1
  return Buffer.from(`solana-signed-tx-${tag}-${txCounter}-${Date.now()}`).toString('base64')
}

function mockRpc(deltaUsdc = 0.001, sig = '5MppConfirmedSig111111111111111111111111111111'): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string }
    switch (body.method) {
      case 'getLatestBlockhash':
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            context: { slot: 420 },
            value: { blockhash: 'CyVJ9wXu4QzCiHjooksJXKQw2qbH4JThbPKPcLS1Bf2u', lastValidBlockHeight: 999999 },
          },
        })
      case 'sendTransaction':
        return Response.json({ jsonrpc: '2.0', id: 1, result: sig })
      case 'getSignatureStatuses':
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: { context: { slot: 421 }, value: [{ confirmationStatus: 'confirmed', err: null }] },
        })
      case 'getTransaction':
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            meta: {
              err: null,
              preTokenBalances: [{ owner: PAYER, mint: USDC_DEVNET, uiTokenAmount: { uiAmount: 10 } }],
              postTokenBalances: [
                { owner: PAYER, mint: USDC_DEVNET, uiTokenAmount: { uiAmount: 10 - deltaUsdc } },
                { owner: TREASURY, mint: USDC_DEVNET, uiTokenAmount: { uiAmount: deltaUsdc } },
              ],
            },
          },
        })
      default:
        throw new Error(`unexpected rpc method: ${body.method}`)
    }
  }) as typeof fetch
}

function x402Cfg(overrides: Partial<X402Config> = {}): X402Config {
  return {
    treasury: TREASURY,
    network: 'devnet',
    priceUsdc: 0.001,
    fetch: mockRpc(),
    ...overrides,
  }
}

function buildDualStackGateway(overrides: Partial<X402Config> = {}) {
  const provider = mockProvider(async () => ({
    content: 'settled dual-stack completion',
    toolCalls: [],
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 120, outputTokens: 40 },
  }))
  const store = new MemoryApiKeyStore()
  const payments: Array<{ payer?: string; signature: string; amountUsdc: number }> = []
  const app = createGatewayApp({
    candidates: [candidate('anthropic', provider, [model('claude-haiku-4-5')])],
    apiKeys: ['sk-static-bearer-key'],
    keyStore: store,
    x402: x402Cfg(overrides),
    onX402Payment: (p) => payments.push(p),
  })
  return { app, provider, store, payments }
}

// ── 1. Pure Codec & Wire Interop with `mppx` + `@solana/mpp` ─────────────────

interop('MPP Challenge wire format round-trips cleanly through mppx Challenge.deserialize + Challenge.verify + @solana/mpp schema', () => {
  const { challenge, header } = buildMppChallenge(x402Cfg(), {
    resource: '/v1/chat/completions',
    requestUrl: 'https://shipyard-inference.vercel.app/v1/chat/completions',
    secretKey: TEST_SECRET,
  })
  assert.match(header, /^Payment id="/)

  // Parse with official mppx codec
  const parsed = mppx.Challenge.deserialize(header)
  assert.equal(parsed.id, challenge.id)
  assert.equal(parsed.realm, 'shipyard-inference.vercel.app')
  assert.equal(parsed.method, 'solana')
  assert.equal(parsed.intent, 'charge')

  // Stateless HMAC verification in BOTH our verifier and mppx's Challenge.verify!
  assert.equal(verifyMppChallengeId(challenge, TEST_SECRET), true)
  assert.equal(mppx.Challenge.verify(parsed, { secretKey: TEST_SECRET }), true)
  assert.equal(mppx.Challenge.verify(parsed, { secretKey: 'wrong-secret-key-at-least-32-bytes!!' }), false)

  // Validate request payload against @solana/mpp's official charge.schema.request
  const validatedReq = solanaMpp.charge.schema.request.parse(parsed.request)
  assert.equal(validatedReq.amount, '1000')
  assert.equal(validatedReq.currency, USDC_DEVNET)
  assert.equal(validatedReq.recipient, TREASURY)

  // Tampering any HMAC-bound field invalidates the stateless ID
  const tampered = { ...challenge, request: { ...challenge.request, amount: '1' } }
  assert.equal(verifyMppChallengeId(tampered, TEST_SECRET), false)
  assert.equal(mppx.Challenge.verify(tampered as unknown as Record<string, unknown>, { secretKey: TEST_SECRET }), false)
})

interop('MPP Credential serialized by mppx Credential.serialize parses cleanly in Authorization and Payment-Authorization', () => {
  const { header: wwwAuth } = buildMppChallenge(x402Cfg(), {
    requestUrl: 'https://shipyard.local/v1/chat/completions',
    secretKey: TEST_SECRET,
  })
  const mppxChallenge = mppx.Challenge.deserialize(wwwAuth)
  const txBase64 = nextSignedTxBase64('codec')
  const payload = solanaMpp.charge.schema.credential.payload.parse({
    type: 'transaction',
    transaction: txBase64,
  })
  const wireCred = mppx.Credential.serialize({ challenge: mppxChallenge, payload })

  // Standard `Authorization: Payment <b64url>`
  const fromAuth = parseMppCredentialFromHeaders({ authorization: wireCred })
  assert.equal(fromAuth.present, true)
  assert.ok(fromAuth.present && fromAuth.ok)
  assert.equal(fromAuth.credential.payload.type, 'transaction')
  assert.equal(fromAuth.credential.payload.transaction, txBase64)

  // `Payment-Authorization: Payment <b64url>` alongside unrelated Authorization header
  const fromPayAuth = parseMppCredentialFromHeaders({
    authorization: 'Bearer sk-unrelated',
    paymentAuthorization: wireCred,
  })
  assert.equal(fromPayAuth.present, true)
  assert.ok(fromPayAuth.present && fromPayAuth.ok)
  assert.equal(fromPayAuth.credential.challenge.id, mppxChallenge.id)

  // Multiple Payment credentials across headers must be rejected per spec
  const dup = parseMppCredentialFromHeaders({
    authorization: wireCred,
    paymentAuthorization: wireCred,
  })
  assert.equal(dup.present, true)
  assert.ok(dup.present && !dup.ok)
  assert.match(dup.error, /Multiple Payment/)

  // Plain Bearer tokens never trigger MPP parsing
  assert.equal(hasMppPaymentScheme('Bearer sk-shipyard-12345'), false)
  assert.equal(parseMppCredentialFromHeaders({ authorization: 'Bearer sk-shipyard-12345' }).present, false)
})

interop('MPP Payment-Receipt header deserializes cleanly via mppx Receipt.deserialize & Receipt.fromResponse', () => {
  const encoded = formatMppReceipt({
    reference: '5SolanaTxSig11111111111111111111111111111111',
    challengeId: 'abc123challenge',
    fundingCurrency: USDC_MAINNET,
  })
  const decoded = mppx.Receipt.deserialize(encoded)
  assert.equal(decoded.method, 'solana')
  assert.equal(decoded.status, 'success')
  assert.equal(decoded.reference, '5SolanaTxSig11111111111111111111111111111111')
  assert.equal(decoded.challengeId, 'abc123challenge')

  const resp = new Response('{}', { status: 200, headers: { 'Payment-Receipt': encoded } })
  const fromResp = mppx.Receipt.fromResponse(resp)
  assert.equal(fromResp.reference, '5SolanaTxSig11111111111111111111111111111111')
})

interop('canonicalJson sorts nested keys per RFC 8785 and computeMppChallengeId matches mppx HMAC output byte-for-byte', () => {
  assert.equal(canonicalJson({ z: [2, { b: 1, a: 0 }], a: 'hi', u: undefined }), '{"a":"hi","z":[2,{"a":0,"b":1}]}')
  const base = {
    realm: 'api.example.com',
    method: 'solana' as const,
    intent: 'charge' as const,
    expires: '2030-01-01T00:00:00.000Z',
    opaque: Buffer.from('{"_mpp_nonce":"n1"}').toString('base64url'),
    request: {
      amount: '1000',
      currency: USDC_DEVNET,
      recipient: TREASURY,
      methodDetails: { decimals: 6, network: 'devnet' as const, tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
    },
  }
  const id = computeMppChallengeId(base, TEST_SECRET)
  assert.equal(id.length, 43)
  assert.equal(mppx.Challenge.verify({ id, ...base }, { secretKey: TEST_SECRET }), true)
})

// ── 2. Dual-Stack Gateway 402 & Settlement (`/v1/chat/completions`, `/v1/responses`, `/v1/messages`) ─

interop('Dual-stack 402 emits BOTH WWW-Authenticate: Payment and x402 PAYMENT-REQUIRED + JSON accepts[] across all 3 surfaces', async () => {
  const { app } = buildDualStackGateway()
  const surfaces = [
    { path: '/v1/chat/completions', body: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] } },
    { path: '/v1/responses', body: { model: 'auto', input: 'hi' } },
    { path: '/v1/messages', body: { model: 'auto', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] } },
  ]
  for (const s of surfaces) {
    const res = await app.request(`http://shipyard.local${s.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(s.body),
    })
    assert.equal(res.status, 402, `${s.path} should return 402`)
    const wwwAuth = res.headers.get('www-authenticate')
    assert.ok(wwwAuth, `${s.path} must include WWW-Authenticate`)
    const mppCh = mppx.Challenge.fromResponse(res)
    assert.equal(mppCh.method, 'solana')
    assert.equal(mppCh.intent, 'charge')
    assert.equal(mppCh.realm, 'shipyard.local')

    const payReqHdr = res.headers.get('payment-required')
    assert.ok(payReqHdr, `${s.path} must include x402 v2 payment-required header`)
    const decodedX402 = decodePaymentRequiredHeader(payReqHdr)
    assert.equal(decodedX402.accepts[0]?.payTo, TREASURY)

    const json = (await res.json()) as { accepts: Array<{ payTo: string; amount: string }> }
    assert.equal(json.accepts[0]?.payTo, TREASURY)
    assert.equal(json.accepts[0]?.amount, '1000')
  }
})

interop('MPP settlement via Authorization: Payment and Payment-Authorization: Payment settles via verifyX402Payment, attaches Payment-Receipt + x-payment-response, and blocks replay', async () => {
  const { app, payments } = buildDualStackGateway()

  // 1. Probe 402 on /v1/chat/completions
  const probe = await app.request('http://shipyard.local/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello mpp' }] }),
  })
  assert.equal(probe.status, 402)
  const challenge = mppx.Challenge.fromResponse(probe)

  // 2. Build signed credential with mppx Credential.serialize & retry via `Authorization: Payment ...`
  const tx1 = nextSignedTxBase64('auth-header')
  const cred1 = mppx.Credential.serialize({
    challenge,
    payload: { type: 'transaction', transaction: tx1 },
  })
  const paidRes = await app.request('http://shipyard.local/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: cred1 },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hello mpp' }] }),
  })
  assert.equal(paidRes.status, 200)
  const receipt = mppx.Receipt.fromResponse(paidRes)
  assert.equal(receipt.method, 'solana')
  assert.equal(receipt.status, 'success')
  assert.equal(receipt.reference, '5MppConfirmedSig111111111111111111111111111111')
  assert.ok(paidRes.headers.get('x-payment-response'), 'x-payment-response also attached')
  assert.ok(paidRes.headers.get('payment-response'), 'PAYMENT-RESPONSE accessible')
  assert.match(paidRes.headers.get('cache-control') ?? '', /private/)
  assert.equal(payments.length, 1)
  assert.equal(payments[0]?.payer, PAYER)

  // 3. Replay of the exact same MPP credential (same signed tx bytes) MUST fail 409 via verifyX402Payment consumed fence!
  const replayRes = await app.request('http://shipyard.local/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: cred1 },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'replay attempt' }] }),
  })
  assert.equal(replayRes.status, 409)
  assert.equal(replayRes.headers.get('www-authenticate'),null)

  // 4. Pay via `Payment-Authorization: Payment ...` on `/v1/messages` AND `/v1/responses`
  for (const route of [
    { path: '/v1/messages', body: { model: 'auto', max_tokens: 32, messages: [{ role: 'user', content: 'anthropic mpp' }] } },
    { path: '/v1/responses', body: { model: 'auto', input: 'responses mpp' } },
  ]) {
    const p402 = await app.request(`http://shipyard.local${route.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(route.body),
    })
    assert.equal(p402.status, 402)
    const ch = mppx.Challenge.fromResponse(p402)
    const cred = mppx.Credential.serialize({
      challenge: ch,
      payload: { type: 'transaction', transaction: nextSignedTxBase64(route.path) },
    })
    const ok = await app.request(`http://shipyard.local${route.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Payment-Authorization': cred },
      body: JSON.stringify(route.body),
    })
    assert.equal(ok.status, 200, `${route.path} settled via Payment-Authorization`)
    const r = mppx.Receipt.fromResponse(ok)
    assert.equal(r.reference, '5MppConfirmedSig111111111111111111111111111111')
  }
})

interop('MPP rejects forged challenge IDs, expired challenges, wrong realm, and push-only signature payloads with 402', async () => {
  const cfg = x402Cfg()
  const { challenge } = buildMppChallenge(cfg, {
    requestUrl: 'https://shipyard.local/v1/chat/completions',
    secretKey: TEST_SECRET,
    nowMs: 1_700_000_000_000,
    ttlMs: 60_000,
  })

  // Expired
  const expiredCheck = verifyMppCredentialForX402(
    cfg,
    { challenge, payload: { type: 'transaction', transaction: nextSignedTxBase64('exp') } },
    { secretKey: TEST_SECRET, expectedRealm: 'shipyard.local', nowMs: 1_700_000_120_000 },
  )
  assert.equal(expiredCheck.ok, false)
  if (!expiredCheck.ok) assert.match(expiredCheck.error, /expired/)

  // Wrong realm
  const realmCheck = verifyMppCredentialForX402(
    cfg,
    { challenge, payload: { type: 'transaction', transaction: nextSignedTxBase64('realm') } },
    { secretKey: TEST_SECRET, expectedRealm: 'other.host', nowMs: 1_700_000_010_000 },
  )
  assert.equal(realmCheck.ok, false)

  // Unsupported type="signature"
  const sigCheck = verifyMppCredentialForX402(
    cfg,
    { challenge, payload: { type: 'signature', signature: '5abc' } },
    { secretKey: TEST_SECRET, expectedRealm: 'shipyard.local', nowMs: 1_700_000_010_000 },
  )
  assert.equal(sigCheck.ok, false)

  // Gateway rejects tampered challenge ID end-to-end without calling RPC
  let rpcCalled = false
  const { app } = buildDualStackGateway({
    fetch: (async () => {
      rpcCalled = true
      return new Response('{}')
    }) as unknown as typeof fetch,
  })
  const probe = await app.request('http://shipyard.local/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  const liveCh = mppx.Challenge.fromResponse(probe)
  const forged = { ...liveCh, id: 'A'.repeat(43) }
  const forgedHeader = mppx.Credential.serialize({
    challenge: forged,
    payload: { type: 'transaction', transaction: nextSignedTxBase64('forged') },
  })
  const res = await app.request('http://shipyard.local/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: forgedHeader },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(res.status, 402)
  assert.equal(rpcCalled, false, 'Stateless HMAC rejection must short-circuit before Solana RPC')
})

// ── 3. Zero Regressions on Bearer API keys, x402 v1/v2, and upto ─────────────

test('Bearer API keys (static + store-issued + scoped) and x402 v1/v2 work with zero regressions alongside MPP', async () => {
  const { app, store } = buildDualStackGateway()
  const { key: issuedKey } = await store.issue({ label: 'agent-bearer', scopes: ['chat:write', 'messages:write'] }, Date.now())

  // Static Bearer on /v1/chat/completions & /v1/responses
  for (const [path, body] of [
    ['/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }],
    ['/v1/responses', { model: 'auto', input: 'hi' }],
  ] as const) {
    const res = await app.request(`http://shipyard.local${path}`, {
      method: 'POST',
      headers: { authorization: 'Bearer sk-static-bearer-key', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('payment-receipt'), null, 'Bearer key call emits no payment receipt')
  }

  // Scoped store Bearer key works on /v1/chat/completions & /v1/messages
  const scopedChat = await app.request('http://shipyard.local/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${issuedKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(scopedChat.status, 200)

  // x402 v1 (`X-PAYMENT`) and v2 (`PAYMENT-SIGNATURE`) both settle via x402
  for (const hdrName of ['x-payment', 'payment-signature'] as const) {
    const x402Payload = Buffer.from(
      JSON.stringify({
        x402Version: 1,
        scheme: 'exact',
        network: 'solana-devnet',
        payload: { transaction: nextSignedTxBase64(hdrName) },
      }),
    ).toString('base64')
    const res = await app.request('http://shipyard.local/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', [hdrName]: x402Payload },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    })
    assert.equal(res.status, 200, `${hdrName} succeeds`)
    const xResp = res.headers.get('x-payment-response')
    assert.ok(xResp)
    assert.equal(decodePaymentResponseHeader(xResp).success, true)
    assert.equal(res.headers.get('payment-receipt'), null)
  }

  // Metered upto must never advertise an exact-price bypass
  const op = Keypair.generate()
  const { app: uptoApp } = buildDualStackGateway({
    scheme: 'upto',
    perTokenUsdc: 0.00001,
    operatorSecret: op.secretKey,
  })
  const upto402 = await uptoApp.request('http://shipyard.local/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
  })
  assert.equal(upto402.status, 402)
  assert.ok(upto402.headers.get('payment-required'))
  assert.equal(upto402.headers.get('www-authenticate'), null)
})


interop('Discovery advertises only configured Solana charges', () => {
  const doc = JSON.parse(readFileSync(new URL('../public/agent-docs/openapi.json', import.meta.url), 'utf8'))
  const paths = ['/v1/chat/completions','/v1/messages','/v1/responses']
  for (const path of paths) {
    assert.equal(doc.paths[path].post['x-payment-info'], undefined)
    doc.paths[path].post['x-payment-info'] = buildMppOpenApiPaymentInfo(x402Cfg())
  }
  assert.deepEqual(mppxDiscovery.validate(doc).filter(i => i.severity === 'error'), [])
  for (const path of paths) {
    const op = mppxDiscovery.listOperations(doc).find(o=>o.path===path && o.method==='post')
    assert.equal(op?.offers[0]?.amount,'1000')
    assert.equal(op?.offers[0]?.currency,USDC_DEVNET)
    assert.equal(op?.offers[0]?.recipient,TREASURY)
  }
})

const path = '/v1/chat/completions'
const chat = {model:'auto',messages:[{role:'user',content:'offline'}]}
function paymentPair(transaction = nextSignedTxBase64()) {
  const {header} = buildMppChallenge(x402Cfg(), {resource:path,requestUrl:'https://shipyard.local'+path})
  const challenge = Object.fromEntries([...header.matchAll(/(\w+)="([^"]+)"/g)].map(m=>[m[1],m[2]]))
  const payload = {type:'transaction',transaction}
  return {
    authorization: 'Payment '+Buffer.from(JSON.stringify({challenge,payload})).toString('base64url'),
    'x-payment': Buffer.from(JSON.stringify({payload})).toString('base64'),
  }
}
function send(app: ReturnType<typeof createGatewayApp>,headers:Record<string,string>,route=path,body:unknown=chat){
  return app.request('https://shipyard.local'+route,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)})
}

test('Ambiguous proofs, other routes, disabled MPP and malformed input never submit payment',async()=>{
  let calls=0
  const fetch = async()=>{calls++;throw Error('unexpected RPC')}
  const {app}=buildDualStackGateway({fetch})
  const both=paymentPair()
  const mpp={authorization:both.authorization}
  assert.equal((await send(app,both)).status,400)
  assert.equal((await send(app,{...mpp,'payment-authorization':mpp.authorization})).status,400)
  assert.equal((await send(app,mpp,'/v1/responses',{input:'offline'})).status,402)
  assert.equal((await send(app,mpp,path,{})).status,400)
  const disabled=buildDualStackGateway({fetch,mppDisabled:true}).app
  assert.equal((await send(disabled,{})).headers.get('www-authenticate'),null)
  assert.equal((await send(disabled,mpp)).status,400)
  assert.equal(calls,0)
})

test('Exact claims fence MPP and x402 concurrently across gateway instances',async()=>{
  const used = new Set<string>()
  let submissions=0
  const rpc=mockRpc()
  const cfg:X402Config=x402Cfg({
    consumeOnce: async key=>{
      assert.match(key,/^exact:[a-f0-9]{64}$/)
      if(used.has(key))return false
      used.add(key)
      return true
    },
    fetch: async (url,init)=>{
      if(JSON.parse(String(init?.body)).method==='sendTransaction')submissions++
      return rpc(url,init)
    },
  })
  const first=buildDualStackGateway(cfg), second=buildDualStackGateway(cfg)
  const pair=paymentPair()
  const results=await Promise.all([send(first.app,{authorization:pair.authorization}),send(second.app,{'x-payment':pair['x-payment']})])
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  assert.equal(submissions,1)
  assert.equal(first.payments.length+second.payments.length,1)
  assert.equal(used.size,1)
})

test('Missing metering proof, underpayment by one atomic unit and unavailable claim store deny service',async()=>{
  const {app,provider}=buildDualStackGateway({fetch:mockRpc(0.000999)})
  assert.equal((await send(app,{authorization:paymentPair().authorization})).status,503)
  assert.equal(provider.calls.length,0)
  let rpc=0
  const unavailable=buildDualStackGateway({
    consumeOnce:async()=>{throw Error('unavailable')},
    fetch:async()=>{rpc++;throw Error('unexpected')},
  })
  assert.equal((await send(unavailable.app,{authorization:paymentPair().authorization})).status,503)
  assert.equal(rpc,0)
  assert.equal(unavailable.provider.calls.length,0)
})

test('A configured exact gateway without key auth still requires payment and never also draws wallet credits',async()=>{
  const { MemoryCreditStore }=await import('../src/tender/credit-store.js')
  const credits=new MemoryCreditStore()
  const {provider}=buildDualStackGateway()
  const app=createGatewayApp({candidates:[candidate('c',provider,[model('m')])],x402:x402Cfg(),creditStore:credits})
  assert.equal((await send(app,{})).status,402)
  const result=await send(app,{authorization:paymentPair().authorization},path,{...chat,model:'m'})
  assert.equal(result.status,200)
  assert.equal(await credits.balance(PAYER),0)
})

test('After settlement a spend refusal carries the receipt and cannot trigger another 402 retry',async()=>{
  const { MemorySpendTracker }=await import('../src/gateway/spend.js')
  const tracker = new MemorySpendTracker({defaultCeilingUsd:1})
  tracker.record(PAYER,2)
  const {provider}=buildDualStackGateway()
  const app=createGatewayApp({candidates:[candidate('c',provider,[model('m')])],x402:x402Cfg(),spend:{tracker}})
  const result=await send(app,{authorization:paymentPair().authorization})
  assert.equal(result.status,409)
  assert.ok(result.headers.get('payment-receipt'))
  assert.ok(result.headers.get('payment-response'))
  assert.equal(result.headers.get('payment-required'),null)
  assert.equal(provider.calls.length,0)
})

test('Provider failure after charge retains settlement receipt',async()=>{
  const provider=mockProvider(async()=>{throw Error('offline failure')})
  const app=createGatewayApp({candidates:[candidate('c',provider,[model('m')])],x402:x402Cfg()})
  const result=await send(app,{authorization:paymentPair().authorization})
  assert.equal(result.ok,false)
  assert.notEqual(result.status,402)
  assert.ok(result.headers.get('payment-receipt'))
  assert.match(result.headers.get('cache-control') ?? '',/no-store/)
})

const selectCharge = {'Accept-Payment':'solana/charge'}
const metered = () => ({
  scheme: 'upto' as const, perTokenUsdc: 0.000001, operatorSecret: Keypair.generate().secretKey,
  priceUsdc: 0.001, mppPriceUsdc: 0.000501,
})

test('Metered gateway preserves ordinary x402 and requires separate MPP pricing and explicit negotiation', async () => {
  const { app } = buildDualStackGateway(metered())
  for (const headers of [{}, {'Accept-Payment':'*/*'}]) {
    const res = await send(app,headers)
    assert.equal(res.status,402)
    assert.equal(res.headers.get('www-authenticate'), null)
    const [offer] = decodePaymentRequiredHeader(res.headers.get('payment-required')!).accepts
    assert.equal(offer.scheme,'upto')
    assert.equal(offer.amount,'1000')
  }
  for (const mppPriceUsdc of [undefined, -1, 0, 0.0000001, NaN]) {
    const disabled=buildDualStackGateway({...metered(),mppPriceUsdc}).app
    assert.equal((await send(disabled,selectCharge)).status,400)
  }
  const probe=await send(app,selectCharge)
  assert.equal(probe.status,402)
  assert.ok(probe.headers.get('www-authenticate'))
  assert.equal(probe.headers.get('payment-required'),null)
  assert.equal((await probe.json()).accepts,undefined)
})

interop('Metered MPP requires the same selection on retry and uses the independent price and shared claim', async () => {
  const claims = new Set<string>()
  const cfg = {...metered(),fetch:mockRpc(0.000501),consumeOnce:async (k:string) => {
    if (claims.has(k)) return false
    claims.add(k)
    return true
  }}
  const {app,payments} = buildDualStackGateway(cfg)
  const challenge=mppx.Challenge.fromResponse(await send(app,selectCharge))
  assert.equal(solanaMpp.charge.schema.request.parse(challenge.request).amount,'501')
  const authorization=mppx.Credential.serialize({challenge,payload:{type:'transaction',transaction:nextSignedTxBase64()}})
  assert.equal((await send(app,{authorization})).status,400)
  assert.equal((await send(app,{...selectCharge,'x-payment':paymentPair()['x-payment']})).status,400)
  assert.equal(claims.size,0)
  const headers={...selectCharge,authorization}
  const result=await send(app,headers)
  assert.equal(result.status,200)
  assert.equal(mppx.Receipt.fromResponse(result).status,'success')
  assert.equal(payments.length,1)
  assert.equal(payments[0].amountUsdc,0.000501)
  assert.equal((await send(buildDualStackGateway(cfg).app,headers)).status,409)
  assert.equal(claims.size,1)
})

test('Supabase claim store validates the returned key and duplicate result',async()=>{
  const {SupabaseOAuthStore}=await import('../src/gateway/oauth.js')
  const results:unknown[]=[[{k:'exact:test'}],[],[{k:'other'}],{length:1}]
  const store=new SupabaseOAuthStore({url:'https://example.invalid',key:'fixture',fetch:async(url,init)=>{
    assert.equal(url,'https://example.invalid/rest/v1/shipyard_oauth_once')
    assert.equal(new Headers(init?.headers).get('prefer'),'resolution=ignore-duplicates,return=representation')
    assert.deepEqual(JSON.parse(String(init?.body)),{k:'exact:test',expires_at:1234})
    return Response.json(results.shift())
  }})
  const claim=()=>store.consumeOnce('exact:test',1234)
  assert.equal(await claim(),true)
  assert.equal(await claim(),false)
  await assert.rejects(claim,/Invalid atomic claim/)
  await assert.rejects(claim,/Invalid atomic claim/)
})
