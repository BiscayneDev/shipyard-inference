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
    for (const key of ['ttftMs','durationMs','costUsd','billed','model','provider','failover']) {
      if (ship[key] !== undefined) out[key] = ship[key]
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// SSE transport — the same wire logic the page used to inline, now testable at
// the portal→gateway boundary. `applySseChunk` is the pure piece: the only
// mutable thing it owns is an unterminated-tail buffer, returned explicitly so
// a final frame not closed by a blank line can be flushed on `reader.done`.
// ---------------------------------------------------------------------------

/** Apply one raw SSE frame's `data:` lines to the card (OpenAI shapes only). */
function applySseFrameText(card, raw) {
  let out = card
  for (const line of String(raw).split('\n')) {
    if (line.indexOf('data:') !== 0) continue
    const data = line.slice(5).trim()
    if (data === '[DONE]') continue
    out = applyFrame(out, JSON.parse(data))
  }
  return out
}

/**
 * Fold one text chunk of an SSE body into the card. Frames separate on blank
 * lines; anything not yet terminated stays in `buf` so a frame split across
 * reads never renders early. With `flush` (reader.done), the unterminated tail
 * is applied as a final frame and cleared — a truncating upstream must not
 * silently drop its last frame. Returns { card, buf }; throws only on a
 * malformed data payload, which the caller treats as an aborted stream that
 * keeps what already arrived.
 */
export function applySseChunk(card, buf, text = '', flush = false) {
  let out = card
  let rest = buf + text
  let idx
  while ((idx = rest.indexOf('\n\n')) >= 0) {
    const raw = rest.slice(0, idx)
    rest = rest.slice(idx + 2)
    out = applySseFrameText(out, raw)
  }
  if (flush && rest.trim() !== '') {
    out = applySseFrameText(out, rest)
    rest = ''
  }
  return { card: out, buf: flush ? '' : rest }
}

/**
 * One real, billed gateway call: model + prompt through the explicit-model
 * path (`model` named = pinned, no auto-routing), stream SSE into a card. The
 * page only renders the returned result; all transport lives here so tests can
 * stub the whole fetch. Never throws — an aborted/truncated stream returns
 * `status: 'error'` plus every field the card had already received, so the
 * page renders what arrived instead of crashing.
 */
export async function runModelStream({ model, prompt, history = [], onText, headers = {}, fetchFn = globalThis.fetch }) {
  let card = emptyPlaygroundCard()
  try {
    const res = await fetchFn('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        model,
        messages: [...history, { role: 'user', content: prompt }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    })
    if (res.status === 402) return { status: 'unpaid', error: null, card }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      return { status: 'http-error', httpStatus: res.status, error: null, card, body: body.slice(0, 300) }
    }
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const step = await reader.read()
      if (step.done) break
      const previous = card.text
      ;({ card, buf } = applySseChunk(card, buf, dec.decode(step.value, { stream: true })))
      if (card.text !== previous) onText?.(card.text)
    }
    // Stream ended — flush any final frame the upstream never terminated with
    // a blank line (e.g. a truncating upstream), then render.
    ;({ card } = applySseChunk(card, buf, '', true))
    return { status: 'ok', error: null, card }
  } catch (err) {
    return { status: 'error', error: err, card }
  }
}
