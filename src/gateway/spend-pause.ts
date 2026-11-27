/**
 * Operator pause-all spending kill switch — shared operator/gateway state.
 *
 * The token-gated operator api router (`POST /api/spend/pause`) toggles the
 * flag and the inference gateway reads it before its spend checks: a paused
 * gateway refuses every BILLABLE request with a 503 `cap: 'paused'` body,
 * while zero-cost traffic still passes (a $0 bill is never refused).
 *
 * This is a module singleton on purpose: the gateway app and the operator
 * console mount into the SAME process (appliance / control plane), so one
 * shared flag is the whole state machine. A multi-instance deployment pauses
 * per-instance — wire the flag to a shared store before scaling past one.
 * Fail-mode: an operator "pause" is advisory against estimates (unpriceable /
 * `auto` traffic fails open, like the rate cap) — keys can also be revoked
 * for a hard stop.
 */
export const spendPauseState: { paused: boolean } = { paused: false }

export function setSpendPaused(paused: boolean): void {
  spendPauseState.paused = paused
}
