// Playground core (D.1) — the pure client logic for the one-prompt-many-models
// playground page (/playground). Kept as a standalone ES module so tests can
// drive it directly at the portal→gateway boundary and the page only wires UI.
// The page runs the SAME prompt against up to three user-selected models via
// the gateway's explicit-model path — every call is a real, billed request —
// and loads the payment flow from the existing browser payer (upto), which it
// links to at /connect. It never reimplements payments.
//
// SSE discipline: the stream is parsed frame-by-frame and ONLY valid OpenAI
// chunk shapes are consumed (an object with a `choices` array). The gateway's
// cost timings ride as a sibling `x_shipyard` key on a choices:[] chunk — the
// same shape OpenAI uses for usage-only chunks — while bare {x_shipyard}
// frames are ignored.

/** One prompt may be compared across at most this many models per run. */
export const MAX_PLAYGROUND_MODELS = 3

/**
 * Reduce a manifest of user-selected model ids against the routed-candidate
 * options. Graceful by design: never throws. Returns the picked ids (selection
 * order, capped at `max`) and everything refused (the 4th+ model, unknown ids,
 * duplicates) in `rejected` so the page can say WHY a model was left out.
 */
export function pickModels(selectedIds, options, max = MAX_PLAYGROUND_MODELS) {
  const ids = (options || []).map((o) => (o && typeof o === 'object' ? o.id : o))
  const models = []
  const rejected = []
  for (const raw of selectedIds || []) {
    if (models.includes(raw)) continue // duplicate selection: dedupe silently
    if (models.length >= max || !ids.includes(raw)) {
      if (!rejected.includes(raw)) rejected.push(raw)
      continue
    }
    models.push(raw)
  }
  return { models, rejected }
}

/** A fresh per-model comparison card. */
export function emptyPlaygroundCard() {
  return { ttftMs: null, tokens: null, costUsd: null, text: '' }
}

/**
 * Fold one SSE frame into a card. Frames without a `choices` array are not
 * valid OpenAI chunk shapes and are ignored outright (they must never update
 * the card). The x_shipyard receipt trailer (choices:[] + sibling key) fills
 * ttftMs/costUsd; the OpenAI usage chunk fills tokens.
 */
export function applyFrame(state, frame) {
  if (!frame || typeof frame !== 'object' || !Array.isArray(frame.choices)) return state
  const out = { ...state }
  const usage = frame.usage
  if (usage && typeof usage === 'object') {
    out.tokens =
      usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0)
  }
  const delta = frame.choices[0] && frame.choices[0].delta && frame.choices[0].delta.content
  if (typeof delta === 'string') out.text += delta
  const ship = frame.x_shipyard
  if (ship && typeof ship === 'object') {
    if (ship.ttftMs !== undefined) out.ttftMs = ship.ttftMs
    if (ship.costUsd !== undefined) out.costUsd = ship.costUsd
  }
  return out
}
