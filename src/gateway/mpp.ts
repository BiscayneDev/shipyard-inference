// RFC 9110 MPP (`WWW-Authenticate: Payment`, `Authorization` / `Payment-Authorization`,
// `Payment-Receipt`) + OpenAPI `x-payment-info` wire codec for Solana USDC charges,
// Interoperability tests cover `mppx` and `@solana/mpp`.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { atomicFor, usdcMintFor, type X402Config } from './x402.js'

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const MAX_AUTH_LEN = 64 * 1024
const CHALLENGE_ID_LEN = 43
const DEFAULT_TTL_MS = 5 * 60_000


export interface MppSolanaChargeRequest {
  amount: string; currency: string; recipient: string; description?: string; externalId?: string
  methodDetails: { decimals: number; network: 'mainnet' | 'devnet'; tokenProgram: string; recentBlockhash?: string }
}

export interface MppChallenge {
  id: string; realm: string; method: 'solana'; intent: 'charge'; request: MppSolanaChargeRequest
  description?: string; digest?: string; expires?: string; header?: string; opaque?: string
}

export interface MppCredential {
  challenge: MppChallenge
  payload: { type: string; transaction?: string; signature?: string }
  source?: string
}

export interface MppReceipt {
  method: 'solana'; status: 'success'; timestamp: string; reference: string
  challengeId?: string; externalId?: string; fundingCurrency?: string
}

export interface MppPaymentOffer {
  amount: string | null; currency: string; intent: 'charge'; method: 'solana'; recipient?: string; description?: string
}

/** RFC 8785 JSON Canonicalization Scheme (recursive sorted keys, compact). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Cannot canonicalize non-finite number')
    return Object.is(value, -0) ? '0' : JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const entries = Object.keys(obj).sort().flatMap((k) => (obj[k] === undefined ? [] : [`${JSON.stringify(k)}:${canonicalJson(obj[k])}`]))
    return `{${entries.join(',')}}`
  }
  return 'null'
}

const b64uEncode = (utf8: string): string => Buffer.from(utf8, 'utf8').toString('base64url')
const b64uDecode = (encoded: string): string => Buffer.from(encoded, 'base64url').toString('utf8')

export function resolveMppSecret(cfg?: X402Config, env: Record<string, string | undefined> = process.env): string | undefined {
  if (cfg?.mppDisabled || cfg?.scheme === 'upto') return undefined
  const raw = env.MPP_SECRET_KEY?.trim() || env.SHIPYARD_MPP_SECRET_KEY?.trim()
  return raw && Buffer.byteLength(raw) >= 32 ? raw : undefined
}

// The metered operator key is never part of an MPP charge. Hosted instances
// must provide a durable claim store before advertising the separate price.
export function mppChargeConfig(cfg?: X402Config): X402Config | undefined {
  if (!cfg) return undefined
  const priceUsdc = cfg.scheme === 'upto' ? cfg.mppPriceUsdc : cfg.priceUsdc
  if (!priceUsdc || priceUsdc <= 0) return undefined
  const units = Math.round(priceUsdc * 1e6)
  if (!Number.isSafeInteger(units) || units / 1e6 !== priceUsdc) return undefined
  const exact: X402Config = cfg.scheme === 'upto'
    ? { scheme:'exact', priceUsdc, network:cfg.network, treasury:cfg.treasury, usdcMint:cfg.usdcMint,
        rpcUrl:cfg.rpcUrl, fetch:cfg.fetch, confirmTimeoutMs:cfg.confirmTimeoutMs,
        consumeOnce:cfg.consumeOnce, mppDisabled:cfg.mppDisabled }
    : cfg
  return resolveMppSecret(exact) ? exact : undefined
}

export function resolveMppRealm(requestUrl?: string, env: Record<string, string | undefined> = process.env): string {
  const configured = env.MPP_REALM?.trim()
  if (configured && /^[a-z0-9._:-]+$/i.test(configured)) return configured
  if (requestUrl) {
    try {
      const { hostname } = new URL(requestUrl)
      if (hostname && !/[\u0100-\uffff]/.test(hostname)) return hostname
    } catch { /* fall through */ }
  }
  return 'shipyard-inference.vercel.app'
}

function idBindingInput(ch: Omit<MppChallenge, 'id'>): string {
  const slots = [ch.realm, ch.method, ch.intent, b64uEncode(canonicalJson(ch.request)), ch.expires ?? '', ch.digest ?? '']
  if (ch.header && !/^authorization$/i.test(ch.header)) {
    if (!/^payment-authorization$/i.test(ch.header)) throw new Error('Unsupported credential header')
    slots.push(ch.header)
  }
  slots.push(ch.opaque ?? '')
  return slots.join('|')
}

export function computeMppChallengeId(ch: Omit<MppChallenge, 'id'>, secretKey: string): string {
  return createHmac('sha256', Buffer.from(secretKey, 'utf8')).update(Buffer.from(idBindingInput(ch), 'utf8')).digest('base64url')
}

export function verifyMppChallengeId(ch: MppChallenge, secretKey: string): boolean {
  if (typeof ch.id !== 'string' || ch.id.length !== CHALLENGE_ID_LEN) return false
  try {
    const a = Buffer.from(ch.id, 'utf8'), b = Buffer.from(computeMppChallengeId(ch, secretKey), 'utf8')
    return a.length === b.length && timingSafeEqual(a, b)
  } catch { return false }
}

function quoteAuthParam(name: string, value: string, escapeUnicode = false): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  if (!/[\u0100-\uffff]/.test(escaped)) return `${name}="${escaped}"`
  if (escapeUnicode) return `${name}="${escaped.replace(/[\u0100-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`
  throw new Error(`Invalid ${name}: characters above U+00FF cannot be sent in a header`)
}

export function buildMppChallenge(
  cfg: X402Config,
  opts: { resource?: string; requestUrl?: string; secretKey?: string; nowMs?: number; ttlMs?: number; description?: string } = {},
): { challenge: MppChallenge; header: string } {
  const expires = new Date((opts.nowMs ?? Date.now()) + (opts.ttlMs ?? DEFAULT_TTL_MS)).toISOString()
  const realm = resolveMppRealm(opts.requestUrl)
  const secret = opts.secretKey ?? resolveMppSecret(cfg)
  if (!secret || Buffer.byteLength(secret) < 32 || cfg.mppDisabled || cfg.scheme === 'upto') throw new Error('MPP is disabled')
  const meta: Record<string, string> = { _mpp_nonce: randomBytes(16).toString('base64url'), ...(opts.resource ? { resource: opts.resource } : {}) }
  const base: Omit<MppChallenge, 'id'> = {
    realm, method: 'solana', intent: 'charge',
    description: opts.description ?? 'Shipyard inference - per-request USDC',
    expires, opaque: b64uEncode(canonicalJson(meta)),
    request: {
      amount: atomicFor(cfg), currency: usdcMintFor(cfg), recipient: cfg.treasury,
      methodDetails: { decimals: 6, network: cfg.network === 'mainnet' ? 'mainnet' : 'devnet', tokenProgram: TOKEN_PROGRAM },
    },
  }
  const challenge: MppChallenge = { id: computeMppChallengeId(base, secret), ...base }
  const parts = [
    quoteAuthParam('id', challenge.id), quoteAuthParam('realm', challenge.realm),
    quoteAuthParam('method', challenge.method), quoteAuthParam('intent', challenge.intent),
    quoteAuthParam('request', b64uEncode(canonicalJson(challenge.request))),
    ...(challenge.description !== undefined ? [quoteAuthParam('description', challenge.description, true)] : []),
    ...(challenge.expires !== undefined ? [quoteAuthParam('expires', challenge.expires)] : []),
    ...(challenge.opaque !== undefined ? [quoteAuthParam('opaque', challenge.opaque)] : []),
  ]
  return { challenge, header: `Payment ${parts.join(', ')}` }
}

export function hasMppPaymentScheme(value?: string): boolean {
  return !!value && /(?:^|,)\s*Payment(?:\s|,|$)/i.test(value)
}

export function parseMppCredentialFromHeaders(headers: {
  authorization?: string; paymentAuthorization?: string
}): { present: false } | { present: true; ok: true; credential: MppCredential } | { present: true; ok: false; error: string } {
  if ((headers.authorization?.length ?? 0) > MAX_AUTH_LEN || (headers.paymentAuthorization?.length ?? 0) > MAX_AUTH_LEN) {
    return { present: true, ok: false, error: 'MPP credential header exceeds maximum length' }
  }
  const standard = hasMppPaymentScheme(headers.authorization)
  if (!standard && headers.paymentAuthorization === undefined) return { present: false }
  if (standard && headers.paymentAuthorization !== undefined) return { present: true, ok: false, error: 'Multiple Payment credentials provided' }
  const match = /^Payment\s+([A-Za-z0-9_-]+)$/i.exec((headers.paymentAuthorization ?? headers.authorization)!)
  if (!match?.[1]) return { present: true, ok: false, error: 'Malformed MPP Payment credential encoding' }

  try {
    const decoded = JSON.parse(b64uDecode(match[1])) as Record<string, unknown>
    const ch = decoded.challenge as Record<string, unknown> | undefined
    const payload = decoded.payload as Record<string, unknown> | undefined
    if (!ch || typeof ch !== 'object' || Array.isArray(ch) || !payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.type !== 'string') {
      return { present: true, ok: false, error: 'MPP credential missing valid challenge or payload' }
    }
    if (typeof ch.id !== 'string' || typeof ch.realm !== 'string' || ch.method !== 'solana' || ch.intent !== 'charge' || typeof ch.request !== 'string') {
      return { present: true, ok: false, error: 'Unsupported or malformed MPP challenge fields (expected solana/charge)' }
    }
    const reqObj = JSON.parse(b64uDecode(ch.request)) as MppSolanaChargeRequest
    if (!reqObj || typeof reqObj !== 'object' || typeof reqObj.amount !== 'string' || typeof reqObj.currency !== 'string' || typeof reqObj.recipient !== 'string') {
      return { present: true, ok: false, error: 'Malformed MPP challenge request payload' }
    }
    const opaque = typeof ch.opaque === 'string' ? ch.opaque
      : ch.opaque && typeof ch.opaque === 'object' && !Array.isArray(ch.opaque) ? b64uEncode(canonicalJson(ch.opaque)) : undefined
    return {
      present: true, ok: true,
      credential: {
        challenge: {
          id: ch.id, realm: ch.realm, method: 'solana', intent: 'charge', request: reqObj,
          ...(typeof ch.description === 'string' ? { description: ch.description } : {}),
          ...(typeof ch.digest === 'string' ? { digest: ch.digest } : {}),
          ...(typeof ch.expires === 'string' ? { expires: ch.expires } : {}),
          ...(typeof ch.header === 'string' ? { header: ch.header } : {}),
          ...(opaque !== undefined ? { opaque } : {}),
        },
        payload: {
          type: payload.type,
          ...(typeof payload.transaction === 'string' ? { transaction: payload.transaction } : {}),
          ...(typeof payload.signature === 'string' ? { signature: payload.signature } : {}),
        },
        ...(typeof decoded.source === 'string' ? { source: decoded.source } : {}),
      },
    }
  } catch {
    return { present: true, ok: false, error: 'Invalid base64url or JSON in MPP Payment credential' }
  }
}

export function verifyMppCredentialForX402(
  cfg: X402Config, credential: MppCredential, opts: { secretKey?: string; expectedRealm?: string; resource?: string; nowMs?: number } = {},
): { ok: true; x402ProofHeader: string } | { ok: false; error: string } {
  const { challenge, payload } = credential
  const secret = opts.secretKey ?? resolveMppSecret(cfg)
  if (!secret || cfg.mppDisabled || cfg.scheme === 'upto' || !verifyMppChallengeId(challenge, secret)) return { ok: false, error: 'MPP challenge ID failed HMAC verification' }
  if (opts.expectedRealm && challenge.realm.toLowerCase() !== opts.expectedRealm.toLowerCase()) return { ok: false, error: `MPP challenge realm mismatch: expected ${opts.expectedRealm}` }
  const expMs = challenge.expires ? Date.parse(challenge.expires) : Number.NaN
  if (!Number.isFinite(expMs) || expMs <= (opts.nowMs ?? Date.now())) return { ok: false, error: challenge.expires ? 'MPP challenge has expired' : 'MPP challenge missing required expires timestamp' }
  if (opts.resource !== undefined) {
    try {
      const scope = JSON.parse(b64uDecode(challenge.opaque ?? ''))
      if (scope.resource !== opts.resource) return { ok: false, error: 'MPP challenge route mismatch' }
    } catch { return { ok: false, error: 'Invalid MPP route binding' } }
  }
  const expectedNet = cfg.network === 'mainnet' ? 'mainnet' : 'devnet'
  if (
    challenge.request.recipient !== cfg.treasury || challenge.request.currency !== usdcMintFor(cfg) ||
    challenge.request.amount !== atomicFor(cfg) || challenge.request.methodDetails?.network !== expectedNet ||
    challenge.request.methodDetails.decimals !== 6 || challenge.request.methodDetails.tokenProgram !== TOKEN_PROGRAM
  ) return { ok: false, error: 'MPP challenge terms do not match route requirements' }
  if (payload.type !== 'transaction' || !payload.transaction) return { ok: false, error: 'MPP Solana charge requires pull mode payload type="transaction" with base64 transaction' }
  const x402ProofHeader = Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'exact', network: `solana-${expectedNet}`, payload: { transaction: payload.transaction } }), 'utf8').toString('base64')
  return { ok: true, x402ProofHeader }
}

export function formatMppReceipt(params: { reference: string; challengeId?: string; externalId?: string; fundingCurrency?: string; timestamp?: string }): string {
  const receipt: MppReceipt = {
    method: 'solana', status: 'success', timestamp: params.timestamp ?? new Date().toISOString(), reference: params.reference,
    ...(params.challengeId ? { challengeId: params.challengeId } : {}),
    ...(params.externalId ? { externalId: params.externalId } : {}),
    ...(params.fundingCurrency ? { fundingCurrency: params.fundingCurrency } : {}),
  }
  return b64uEncode(JSON.stringify(receipt))
}

export function buildMppOpenApiPaymentInfo(
  cfg?: Partial<Pick<X402Config, 'treasury' | 'network' | 'priceUsdc' | 'usdcMint'>>,
  description = 'Per-call Solana USDC settlement via MPP or x402',
): { offers: [MppPaymentOffer] } {
  const network = cfg?.network === 'devnet' ? 'devnet' : 'mainnet'
  const mint = cfg?.usdcMint ?? usdcMintFor({ treasury: '', network, priceUsdc: 0 })
  const amount = cfg?.priceUsdc && cfg.priceUsdc > 0 ? String(Math.round(cfg.priceUsdc * 1_000_000)) : null
  return {
    offers: [{
      amount,
      currency: mint,
      description,
      intent: 'charge',
      method: 'solana',
      ...(cfg?.treasury ? { recipient: cfg.treasury } : {}),
    }],
  }
}
