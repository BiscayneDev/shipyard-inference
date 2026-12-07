/**
 * Operator pause-all spending kill switch — shared operator/gateway state.
 *
 * The token-gated operator api router (`POST /api/spend/pause`) toggles the
 * flag and the inference gateway reads it before its spend checks: a paused
 * gateway refuses every BILLABLE request with a 503 `cap: 'paused'` body,
 * while a RESOLVED-zero-cost request still passes (a $0 bill is never
 * refused). FAIL-CLOSED on unestimateable traffic (A.4 spec review): only an
 * estimate of exactly $0 passes — a null estimate (`auto` / unknown /
 * unpriced) BLOCKS, because such traffic routes to priced candidates and
 * records real spend, exactly what the switch exists to stop. (The rate cap
 * is the deliberate opposite: it fails OPEN on null — see
 * billable-gates.ts for the asymmetry rationale. Gate decisions themselves
 * live there too; both chat surfaces consume the same implementation.)
 *
 * This is a module singleton on purpose: the gateway app and the operator
 * console mount into the SAME process (appliance / control plane), so one
 * shared flag is the whole state machine. A multi-instance deployment pauses
 * per-instance — wire the flag to a shared store before scaling past one.
 * Fail-mode: an operator "pause" is estimate-based — genuinely unbillable
 * (resolved-$0) traffic passes — keys can also be revoked for a hard stop.
 */
export const spendPauseState: { paused: boolean } = { paused: false }

export function setSpendPaused(paused: boolean): void {
  spendPauseState.paused = paused
}
