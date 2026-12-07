/**
 * Self-serve key switch.
 *
 * Anonymous key creation (the /keys first-key button, /connect "Generate key",
 * `npx shipyard-inference connect`, and key holders minting more keys) is
 * OPEN by default. Set SHIPYARD_SELF_SERVE_KEYS=off to close it. Closed means:
 * no new keys without the operator token. Existing keys keep working, and key
 * holders can still list, rename, and revoke their keys.
 *
 * Every self-serve key lands in its own project (`ss_…`) with a default daily
 * spend cap (SHIPYARD_SELF_SERVE_DAILY_CAP_USD, default $5/day, per UTC day).
 */
import { checkBearer } from './auth.js'

export const SELF_SERVE_CLOSED_MESSAGE =
  "Shipyard API keys aren't open for self-serve yet. We're opening them to developers soon."

export const SELF_SERVE_CLOSED_BODY = {
  error: SELF_SERVE_CLOSED_MESSAGE,
  code: 'self_serve_closed',
} as const

/** True unless the env explicitly closes self-serve key creation (`off`). */
export function selfServeKeysOpen(env: Record<string, string | undefined>): boolean {
  return (env.SHIPYARD_SELF_SERVE_KEYS ?? '').trim().toLowerCase() !== 'off'
}

/** Project-id prefix marking a project created by a self-serve key. */
export const SELF_SERVE_PROJECT_PREFIX = 'ss_'

/** Daily USD cap applied to each self-serve project unless overridden by env. */
export const DEFAULT_SELF_SERVE_DAILY_CAP_USD = 5

/** The self-serve per-project daily cap: env override when a positive number, else the default. */
export function selfServeDailyCapUsd(env: Record<string, string | undefined>): number {
  const n = Number(env.SHIPYARD_SELF_SERVE_DAILY_CAP_USD)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SELF_SERVE_DAILY_CAP_USD
}

/** The project id a self-serve key's project gets, derived from its user id. */
export function selfServeProjectId(userId: string): string {
  return `${SELF_SERVE_PROJECT_PREFIX}${userId}`
}

export interface MintCheckInput {
  open: boolean
  operatorTokens: string[]
  authHeader: string | undefined
}

/**
 * Whether this request may create a brand-new key.
 * Open ⇒ anyone. Closed ⇒ only a request carrying a configured operator token.
 * With no operator tokens configured, closed means nobody (never fail open).
 */
export function canMintKey(input: MintCheckInput): boolean {
  if (input.open) return true
  if (input.operatorTokens.length === 0) return false
  return checkBearer(input.operatorTokens, input.authHeader)
}

/**
 * Put a page into its "not open yet" state. Pages mark self-serve controls with
 * class `ss` and the closed-state copy with class `cl`; the closed body class
 * flips which set shows.
 */
export function closedPage(html: string, open: boolean): string {
  if (open) return html
  return html.replace('</style></head><body>', '</style></head><body class="closed">')
}

/** CSS shared by pages that have a self-serve closed state. */
export const SELF_SERVE_CSS =
  '.cl{display:none}body.closed .cl{display:block}body.closed span.cl{display:inline-block}body.closed .ss{display:none!important}'
