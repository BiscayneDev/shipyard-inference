/**
 * Per-key spend circuit breaker. The wallet balance is the hard limit (x402
 * handles that); this is the *soft* guardrail on top: a runaway agentic
 * session failing over local→cloud repeatedly could otherwise drain a
 * wallet silently. Keys each get a cumulative USD ceiling; requests that
 * would push past it are blocked with a recoverable 402 (top-up link),
 * never a dead session — `reset` (or a higher ceiling) resumes instantly.
 */

export interface SpendTrackerOptions {
  /** Default cumulative USD ceiling per key. */
  defaultCeilingUsd: number
  /** Per-key ceiling overrides (e.g. a trusted agent gets a higher budget). */
  ceilings?: Record<string, number>
}

export interface SpendTracker {
  /** Decision for a request from `key` with `estimatedCostUsd`. */
  check(key: string, estimatedCostUsd: number): 'allow' | 'block'
  /** Record actual spend for `key` after a completed request. */
  record(key: string, actualCostUsd: number): void
  /** Cumulative USD spent by `key` since the last reset. */
  spent(key: string): number
  /** Reset `key`'s accumulated spend (post-top-up / new budget period). */
  reset(key: string): void
  /**
   * Optional project-level aggregate cap: `checkProject` blocks a request when
   * the AGGREGATE recorded spend across all keys in `projectId` crosses the
   * project ceiling within its window. A drained project blocks even zero-cost
   * keyed requests until the window resets. The cap config is passed per call
   * (the gateway forwards `spend.project`), so no state duplication.
   */
  checkProject?(
    projectId: string,
    cap: { ceilingUsd: number; windowMs: number },
    estimatedCostUsd: number,
  ): 'allow' | 'block'
  /** Record actual spend against `projectId`'s aggregate after completion. */
  recordProject?(
    projectId: string,
    cap: { ceilingUsd: number; windowMs: number },
    actualCostUsd: number,
  ): void
  /** Aggregate USD spent across all keys in `projectId` within the window. */
  projectSpent?(projectId: string, cap: { ceilingUsd: number; windowMs: number }): number
  /** Reset `projectId`'s aggregate (post-top-up / new budget period). */
  resetProject?(projectId: string): void
  /**
   * Optional per-key windowed budget (Hopscotch parity): blocks a request
   * when `key`'s recorded spend WITHIN a rolling `windowMs` window crosses
   * `ceilingUsd`. Mirrors the per-key breaker's free-traffic semantics: a
   * zero-cost request passes unless the key's window spend has already
   * reached the ceiling (protected path — a blown window stays blown until
   * it rolls over or an operator resets).
   */
  checkKeyWindow?(
    key: string,
    cap: { ceilingUsd: number; windowMs: number },
    estimatedCostUsd: number,
  ): 'allow' | 'block'
  /** Record actual spend against `key`'s rolling window after completion. */
  recordKeyWindow?(
    key: string,
    cap: { ceilingUsd: number; windowMs: number },
    actualCostUsd: number,
  ): void
  /**
   * Projection for the portal-visible 402 body: how much `key` has spent
   * inside the current window and when it resets (epoch-ms).
   */
  keyWindowInfo?(
    key: string,
    cap: { ceilingUsd: number; windowMs: number },
  ): { spent: number; resetsAt?: number }
  /** Reset `key`'s window bucket (operator override / new budget period). */
  resetKeyWindow?(key: string): void
  /**
   * Set a per-key ceiling at issuance (e.g. wallet-issued keys get the
   * operator's default wallet-key ceiling so a compromised key can't
   * outspend its balance faster than the breaker allows).
   */
  setCeiling?(key: string, ceilingUsd: number): void
}

/** Hard cap on tracked per-key window buckets (see keyBuckets bounds note). */
export const MAX_KEY_BUCKETS = 10_000

export class MemorySpendTracker implements SpendTracker {
  private readonly opts: SpendTrackerOptions
  private readonly spentByKey = new Map<string, number>()

  constructor(opts: SpendTrackerOptions) {
    this.opts = { ...opts, ceilings: { ...(opts.ceilings ?? {}) } }
  }

  /** Issue-time per-key ceiling (wallet-key drawdown guardrail). */
  setCeiling(key: string, ceilingUsd: number): void {
    ;(this.opts.ceilings ??= {})[key] = ceilingUsd
  }

  private ceiling(key: string): number {
    return this.opts.ceilings?.[key] ?? this.opts.defaultCeilingUsd
  }

  check(key: string, estimatedCostUsd: number): 'allow' | 'block' {
    // An already-blown key stays blocked until reset/top-up, even for a
    // zero-cost request — otherwise a drained session keeps paying burst
    // costs on the first priced request after each free one.
    if (this.spent(key) > 0 && this.spent(key) >= this.ceiling(key)) return 'block'
    // Free traffic is always allowed — the breaker guards paid bursts only.
    if (estimatedCostUsd <= 0) return 'allow'
    return this.spent(key) + estimatedCostUsd > this.ceiling(key) ? 'block' : 'allow'
  }

  record(key: string, actualCostUsd: number): void {
    this.spentByKey.set(key, (this.spentByKey.get(key) ?? 0) + actualCostUsd)
  }

  spent(key: string): number {
    return this.spentByKey.get(key) ?? 0
  }

  reset(key: string): void {
    this.spentByKey.delete(key)
  }

  // --- Project-level aggregate cap ---

  private readonly projectBuckets = new Map<
    string,
    { amount: number; windowStart: number }
  >()

  private projectBucket(
    projectId: string,
    cap: { ceilingUsd: number; windowMs: number },
  ): { amount: number; windowStart: number } {
    const b = this.projectBuckets.get(projectId)
    if (b && Date.now() - b.windowStart >= cap.windowMs) {
      this.projectBuckets.delete(projectId)
      return { amount: 0, windowStart: Date.now() }
    }
    return b ?? { amount: 0, windowStart: Date.now() }
  }

  checkProject(
    projectId: string,
    cap: { ceilingUsd: number; windowMs: number },
    estimatedCostUsd: number,
  ): 'allow' | 'block' {
    // DECISION: a drained project stays drained even for zero-cost requests.
    // Unlike the per-key breaker (which allows zero-cost traffic), a project
    // cap is an operator budget — once aggregate recorded spend crosses the
    // ceiling, ALL keyed traffic 402s until the window resets.
    // TOCTOU (in-flight overshoot): check happens at request start, spend is
    // recorded only at completion, so N concurrent in-flight requests each
    // pass checkProject and the aggregate can overshoot the ceiling by up to
    // the sum of their un-recorded costs — bounded by N-1 × per-request
    // estimate. This is accepted for the in-memory reference implementation;
    // a reservation/hold system is deliberately out of scope (YAGNI) until a
    // distributed tracker replaces this one.
    const b = this.projectBucket(projectId, cap)
    if (b.amount >= cap.ceilingUsd) return 'block'
    return b.amount + estimatedCostUsd > cap.ceilingUsd ? 'block' : 'allow'
  }

  recordProject(
    projectId: string,
    cap: { ceilingUsd: number; windowMs: number },
    actualCostUsd: number,
  ): void {
    if (actualCostUsd <= 0) return
    const b = this.projectBuckets.get(projectId)
    if (b && Date.now() - b.windowStart < cap.windowMs) b.amount += actualCostUsd
    else this.projectBuckets.set(projectId, { amount: actualCostUsd, windowStart: Date.now() })
  }

  projectSpent(
    projectId: string,
    cap: { ceilingUsd: number; windowMs: number },
  ): number {
    return this.projectBucket(projectId, cap).amount
  }

  resetProject(projectId: string): void {
    this.projectBuckets.delete(projectId)
  }

  // --- Per-key windowed budget (Hopscotch parity) ---

  // Same bucket discipline as the project cap, but one bucket per KEY: the
  // bucket starts at the key's first recorded spend and rolls over once
  // `windowMs` has elapsed — spent returns to 0, block lifts, `resetsAt` is
  // windowStart + windowMs (portal renders "$15.20 / $18.00, resets at …").
  //
  // BOUNDS: unlike projectBuckets (operator-controlled ids), keys here can be
  // UNVALIDATED bearer strings (auth-disabled / bootstrapAuth modes), so an
  // attacker can mint endless buckets. The map therefore caps at
  // MAX_KEY_BUCKETS with FIFO eviction — the OLDEST-inserted bucket is
  // dropped when a new one arrives at capacity (plain insertion order; no
  // recency bookkeeping). Long-gone keys losing their window state is the
  // safe direction: they just start a fresh window on their next request.
  private readonly keyBuckets = new Map<
    string,
    { amount: number; windowStart: number }
  >()

  private keyBucket(
    key: string,
    cap: { ceilingUsd: number; windowMs: number },
  ): { amount: number; windowStart: number } {
    const b = this.keyBuckets.get(key)
    if (b && Date.now() - b.windowStart >= cap.windowMs) {
      this.keyBuckets.delete(key)
      return { amount: 0, windowStart: Date.now() }
    }
    return b ?? { amount: 0, windowStart: Date.now() }
  }

  checkKeyWindow(
    key: string,
    cap: { ceilingUsd: number; windowMs: number },
    estimatedCostUsd: number,
  ): 'allow' | 'block' {
    // Protected path (mirrors the cumulative breaker): a key whose WINDOW
    // spend has reached the ceiling stays blocked even for a zero-cost
    // request — until the window rolls over. TOCTOU overshoot is accepted
    // exactly as for the project cap (check at start, record at completion).
    const b = this.keyBucket(key, cap)
    if (b.amount > 0 && b.amount >= cap.ceilingUsd) return 'block'
    // Free traffic is always allowed while the window is not blown — the
    // breaker guards paid bursts only.
    if (estimatedCostUsd <= 0) return 'allow'
    return b.amount + estimatedCostUsd > cap.ceilingUsd ? 'block' : 'allow'
  }

  recordKeyWindow(
    key: string,
    cap: { ceilingUsd: number; windowMs: number },
    actualCostUsd: number,
  ): void {
    if (actualCostUsd <= 0) return
    const b = this.keyBuckets.get(key)
    if (b && Date.now() - b.windowStart < cap.windowMs) b.amount += actualCostUsd
    else {
      // Bounded insertion: at capacity, evict the OLDEST-inserted bucket
      // (Map iteration order = insertion order) before creating a new one.
      if (!b && this.keyBuckets.size >= MAX_KEY_BUCKETS) {
        const oldest = this.keyBuckets.keys().next().value
        if (oldest !== undefined) this.keyBuckets.delete(oldest)
      }
      this.keyBuckets.set(key, { amount: actualCostUsd, windowStart: Date.now() })
    }
  }

  keyWindowInfo(
    key: string,
    cap: { ceilingUsd: number; windowMs: number },
  ): { spent: number; resetsAt?: number } {
    const b = this.keyBucket(key, cap)
    return { spent: b.amount, resetsAt: b.windowStart + cap.windowMs }
  }

  resetKeyWindow(key: string): void {
    this.keyBuckets.delete(key)
  }
}
