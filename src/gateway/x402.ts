// x402 charging for the gateway: pay-per-call inference in USDC on Solana.
//
// When a request arrives without valid auth and x402 is configured, the
// gateway answers 402 with a payment requirement (the standard `accepts` shape
// `createPayingFetch` parses). The client — any wallet, Paybox included —
// settles by signing a USDC transfer to the treasury and retrying with the
// `X-PAYMENT` header (base64 `{x402Version, network, payload: {transaction}}`,
// the wire shape `createSolanaPayProvider` emits). The gateway then:
//
//   1. submits the signed transaction on-chain via plain RPC (no web3.js),
//   2. waits for confirmation,
//   3. checks the treasury's USDC balance delta actually covers the price
//      (the same robustness rule as `verifyDeposit`: balance deltas, not
//      instruction parsing), and
//   4. marks the transaction consumed so one payment serves one request.
//
// Money safety: every served request requires a freshly signed transfer that
// the gateway itself submits — the signed bytes are the money. Both protocols
// claim identical bytes once, using shared storage when configured or an
// instance-local fence for standalone use.

import { randomBytes, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import bs58 from 'bs58'

// ── Config ───────────────────────────────────────────────────────────────────

const USDC_MINT = {
  mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  devnet: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
} as const

const DEFAULT_RPC = {
  mainnet: 'https://api.mainnet-beta.solana.com',
  devnet: 'https://api.devnet.solana.com',
} as const

export interface X402Config {
  /** Treasury address that receives the payer's USDC. */
  treasury: string
  /** Solana cluster the payment settles on. */
  network: 'mainnet' | 'devnet'
  /**
   * Billing scheme. `exact` (default): flat price per request. `upto`: metered
   * per-token — the 402 authorizes a ceiling (`priceUsdc`), the actual settles
   * from token usage, and the rest is refunded, via payment channels.
   */
  scheme?: 'exact' | 'upto'
  /** `upto`: price per token, whole USDC (e.g. 0.0001). */
  perTokenUsdc?: number
  /**
   * `upto`: operator keypair bytes (64) — fee payer, voucher signer, rent
   * payer. Funded on the settle network. Required when `scheme` is `upto`.
   */
  operatorSecret?: Uint8Array
  /** Price per request (`exact`) or ceiling per request (`upto`), whole USDC. */
  priceUsdc: number
  rpcUrl?: string
  usdcMint?: string
  /** Underlying RPC transport override (tests). */
  fetch?: typeof fetch
  /** Optional independent exact quote on a metered gateway. Never infer from its ceiling. */
  mppPriceUsdc?: number
  mppDisabled?: boolean
  /** Atomic cross-instance claim, shared by exact MPP and x402. */
  consumeOnce?: (key: string) => Promise<boolean>
  /** How long to poll for confirmation before giving up. Default 45s. */
  confirmTimeoutMs?: number
}

/**
 * Build an {@link X402Config} from the environment, or undefined when charging
 * is off. Requires a treasury (`SHIPYARD_X402_TREASURY_WALLET`, falling back to
 * `TENDER_TREASURY_WALLET` so one treasury serves both surfaces) and a positive
 * `SHIPYARD_X402_PRICE_USDC`. Network follows `SHIPYARD_SETTLE_NETWORK`.
 *
 * `upto` additionally requires `SHIPYARD_X402_PER_TOKEN_USDC` and
 * `SHIPYARD_X402_OPERATOR_KEY` (path to a JSON keypair file, or a
 * comma-separated byte list, or base58).
 */
export function x402Config(env: Record<string, string | undefined> = process.env): X402Config | undefined {
  const treasury = (env.SHIPYARD_X402_TREASURY_WALLET ?? env.TENDER_TREASURY_WALLET)?.trim()
  const price = Number(env.SHIPYARD_X402_PRICE_USDC)
  if (!treasury || !Number.isFinite(price) || price <= 0) return undefined
  const scheme = env.SHIPYARD_X402_SCHEME === 'upto' ? 'upto' : 'exact'
  const base: X402Config = {
    treasury,
    network: env.SHIPYARD_SETTLE_NETWORK === 'mainnet' ? 'mainnet' : 'devnet',
    priceUsdc: price,
    rpcUrl: env.SHIPYARD_SETTLE_RPC_URL?.trim() || undefined,
    usdcMint: env.SHIPYARD_SETTLE_USDC_MINT?.trim() || undefined,
  }
  if (scheme !== 'upto') return base
  const perToken = Number(env.SHIPYARD_X402_PER_TOKEN_USDC)
  const operatorSecret = parseOperatorKey(env.SHIPYARD_X402_OPERATOR_KEY)
  if (!Number.isFinite(perToken) || perToken <= 0) {
    console.warn('[shipyard-inference] x402 scheme=upto requires SHIPYARD_X402_PER_TOKEN_USDC > 0 — falling back to exact')
    return { ...base, mppDisabled: true }
  }
  if (!operatorSecret) {
    console.warn(
      '[shipyard-inference] x402 scheme=upto requires SHIPYARD_X402_OPERATOR_KEY (JSON keypair path, byte list, or base58) — falling back to exact',
    )
    return { ...base, mppDisabled: true }
  }
  const priceText = env.SHIPYARD_MPP_PRICE_USDC?.trim() ?? ''
  const mppPriceUsdc = /^\d+(?:\.\d{1,6})?$/.test(priceText) ? Number(priceText) : undefined
  return { ...base, scheme, perTokenUsdc: perToken, operatorSecret, mppPriceUsdc }
}

/** Parse an operator key: JSON keypair file path, `12,34,…` byte list, or base58. */
function parseOperatorKey(raw: string | undefined): Uint8Array | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  // JSON file path
  if (/\.json$/i.test(value)) {
    try {
      const parsed = JSON.parse(readFileSync(value, 'utf8')) as number[]
      if (Array.isArray(parsed) && parsed.length === 64) return Uint8Array.from(parsed)
    } catch {
      /* fall through */
    }
  }
  // Comma-separated byte list
  if (/^\d+(,\s*\d+)+$/.test(value)) {
    const bytes = value.split(',').map((b) => Number(b.trim()))
    if (bytes.length === 64) return Uint8Array.from(bytes)
  }
  // Base58 secret key (64 bytes)
  try {
    const bytes = bs58.decode(value)
    if (bytes.length === 64) return bytes
  } catch {
    /* fall through */
  }
  return undefined
}

const usdcMintFor = (cfg: X402Config): string => cfg.usdcMint ?? USDC_MINT[cfg.network]
const rpcFor = (cfg: X402Config): string => cfg.rpcUrl ?? DEFAULT_RPC[cfg.network]
/** Atomic USDC (6 decimals) for a whole-USDC price. */
const atomicFor = (cfg: X402Config): string => String(Math.round(cfg.priceUsdc * 1_000_000))

export { usdcMintFor, rpcFor, atomicFor }

// ── Challenge ────────────────────────────────────────────────────────────────

export interface X402Challenge {
  accepts: Array<Record<string, unknown>>
}

/** One-time requirement JSON for a 402 response body. */
export function buildChallenge(cfg: X402Config, resource: string): X402Challenge {
  const amount = atomicFor(cfg)
  return {
    accepts: [
      {
        scheme: 'exact',
        network: `solana-${cfg.network === 'mainnet' ? 'mainnet' : 'devnet'}`,
        asset: usdcMintFor(cfg),
        amount,
        maxAmountRequired: amount,
        payTo: cfg.treasury,
        resource,
        nonce: bs58.encode(randomBytes(16)),
        expiresAt: Date.now() + 10 * 60_000,
        description: 'Shipyard inference — per-request USDC',
      },
    ],
  }
}

// ── Settlement verification ──────────────────────────────────────────────────

export interface X402VerifyResult {
  ok: boolean
  error?: string
  failure?: 'consumed' | 'unavailable'
  /** Payer wallet (owner of the funding token account), for attribution. */
  payer?: string
  /** Confirmed on-chain signature. */
  signature?: string
  /** Whole USDC actually collected. */
  amountUsdc?: number
}

interface RpcTokenBalance {
  owner?: string
  mint: string
  uiTokenAmount: { uiAmount: number | null; amount?: string; decimals?: number }
}

async function rpc<T>(cfg: X402Config, method: string, params: unknown[]): Promise<T> {
  const fetchImpl = cfg.fetch ?? fetch
  const res = await fetchImpl(rpcFor(cfg), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) throw new Error(`solana rpc ${method}: ${res.status}`)
  const body = (await res.json()) as { result?: T; error?: { message?: string } }
  if (body.error) throw new Error(`solana rpc ${method}: ${body.error.message ?? 'error'}`)
  return body.result as T
}

// Consumed payments: tx-hash -> verified at (ms). Instance-local, TTL-pruned.
const consumed = new Map<string, number>()
const CONSUMED_TTL_MS = 60 * 60_000

function pruneConsumed(): void {
  const now = Date.now()
  for (const [k, at] of consumed) {
    if (now - at > CONSUMED_TTL_MS) consumed.delete(k)
  }
}

/** Decode + submit + confirm + credit-check an `X-PAYMENT` proof header. */
export async function verifyX402Payment(cfg: X402Config, paymentHeader: string): Promise<X402VerifyResult> {
  // Decode the wire payload `createSolanaPayProvider`'s default encoder emits.
  let payload: { payload?: { transaction?: string }; network?: string }
  try {
    payload = JSON.parse(Buffer.from(paymentHeader, 'base64').toString('utf8')) as typeof payload
  } catch {
    return { ok: false, error: 'X-PAYMENT is not valid base64 JSON' }
  }
  const txBase64 = payload?.payload?.transaction
  if (typeof txBase64 !== 'string' || !txBase64) {
    return { ok: false, error: 'X-PAYMENT contained no signed transaction' }
  }

  const amount = Number(atomicFor(cfg))
  if (!Number.isSafeInteger(amount) || amount < 1) return {ok:false,failure:'unavailable',error:'Invalid exact price'}
  const bytes = Buffer.from(txBase64, 'base64')
  if (!bytes.length || bytes.length > 1232 || bytes.toString('base64') !== txBase64) {
    return { ok: false, error: 'Invalid transaction encoding or size' }
  }
  const txHash = createHash('sha256').update(bytes).digest('hex')
  pruneConsumed()
  if (consumed.has(txHash)) {
    return { ok: false, failure:'consumed', error: 'payment already consumed for a previous request' }
  }

  // Claim synchronously before the first RPC. Keep ambiguous submissions
  // fenced as well. Durable cross-instance deduplication requires a shared store.
  if (cfg.consumeOnce) {
    try {
      if (await cfg.consumeOnce('exact:' + txHash) !== true) return {ok:false,failure:'consumed',error:'payment already consumed'}
    } catch {
      return {ok:false,failure:'unavailable',error:'Payment claim unavailable'}
    }
  } else {
    consumed.set(txHash, Date.now())
  }

  // A timeout can follow a successful submission. Do not invite repayment.
  let signature: string
  try {
    signature = await rpc<string>(cfg, 'sendTransaction', [
      txBase64,
      { encoding: 'base64', skipPreflight: true },
    ])
  } catch {
    return { ok: false, failure: 'unavailable', error: 'Payment submission unknown' }
  }

  // Wait for confirmation. getSignatureStatuses' result is `{context, value}` —
  // the statuses array lives under `value`.
  if (typeof signature !== 'string' || !signature.trim()) return { ok: false, failure: 'unavailable', error: 'Payment submission failed' }
  const deadline = Date.now() + (cfg.confirmTimeoutMs ?? 45_000)
  let confirmed = false
  while (Date.now() < deadline) {
    const result = await rpc<{ value?: Array<{ confirmationStatus?: string; err: unknown } | null> }>(
      cfg,
      'getSignatureStatuses',
      [[signature], { searchTransactionHistory: true }],
    ).catch(() => ({ value: [] as Array<{ confirmationStatus?: string; err: unknown } | null> }))
    const status = result?.value?.[0]
    if (status?.err) return { ok: false, error: 'payment transaction failed on-chain' }
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
      confirmed = true
      break
    }
    await new Promise((r) => setTimeout(r, 1_500))
  }
  if (!confirmed) return { ok: false, failure: 'unavailable', error: 'payment transaction not confirmed in time' }

  // Credit check: treasury's USDC balance delta covers the price. Balance
  // deltas (not instruction parsing) so transfer/transferChecked both pass.
  const mint = usdcMintFor(cfg)
  const tx = await rpc<{ meta?: { err?: unknown; preTokenBalances?: RpcTokenBalance[]; postTokenBalances?: RpcTokenBalance[] } | null } | null>(
    cfg,
    'getTransaction',
    [signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0, encoding: 'jsonParsed' }],
  ).catch(() => null)
  if (!tx?.meta || tx.meta.err !== null || !Array.isArray(tx.meta.preTokenBalances) || !Array.isArray(tx.meta.postTokenBalances)) return { ok: false, failure: 'unavailable', error: 'payment transaction not found on-chain' }

  const owned = (b: RpcTokenBalance): boolean => b.owner === cfg.treasury && b.mint === mint
  // Use integer base units from Solana. Accept a numeric UI fallback for legacy fixtures.
  const sum = (balances: RpcTokenBalance[]): bigint => balances.filter(owned).reduce((total, b) => {
    const {amount, decimals, uiAmount} = b.uiTokenAmount
    if (amount !== undefined && decimals === 6 && /^\d+$/.test(amount)) return total + BigInt(amount)
    const units = typeof uiAmount === 'number' ? Math.round(uiAmount * 1e6) : NaN
    if (amount !== undefined || !Number.isSafeInteger(units) || units < 0 || units / 1e6 !== uiAmount) throw Error()
    return total + BigInt(units)
  }, 0n)
  let delta: number
  try {
    delta = Number(sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances))
  } catch {
    return { ok:false, failure:'unavailable', error:'Invalid treasury balances' }
  }
  if (!Number.isSafeInteger(delta) || delta < amount) {
    return { ok: false, failure:'unavailable', error: 'Payment credited insufficient USDC to treasury' }
  }

  // Payer = owner of the funding (pre) token account that isn't the treasury.
  const payer =
    tx.meta?.preTokenBalances?.find((b) => b.owner && b.owner !== cfg.treasury && b.mint === mint)?.owner ??
    undefined

  return { ok: true, payer, signature, amountUsdc: delta / 1e6 }
}
