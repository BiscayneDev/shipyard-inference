import type {
  LLMChatParams,
  LLMProvider,
  LLMResponse,
  LLMStreamEvent,
  LLMStreamOptions,
} from '../types.js'
import type { ModelMetadata, ProviderCandidate } from '../router/candidates.js'
import { catalogModelsForRoute } from '../catalog/models.js'
import { OpenAIProvider } from './openai.js'

/** Lyber's OpenAI-compatible API endpoint (`https://www.lyber.ai/`). */
export const LYBER_BASE_URL = 'https://api.lyber.ai/v1'

/**
 * Verified Lyber pin-only model catalog (`lyber/<checkpoint>`), derived from
 * `src/catalog/models.ts` so per-token prices never live in two places.
 * Every row has `pinOnly: true` and `uncensored: true`.
 */
export const LYBER_MODELS: ModelMetadata[] = catalogModelsForRoute('lyber')

/**
 * Automatic failover onto uncensored checkpoints when another provider returns
 * `content_policy_blocked` is a policy decision, NOT an engineering fallback.
 * Hard-defaulted OFF unless explicitly enabled by owner policy.
 */
export const LYBER_CONTENT_POLICY_FAILOVER_DEFAULT = false

export interface LyberProviderOptions {
  apiKey?: string
  baseURL?: string
  defaultModel?: string
  fetch?: typeof fetch
}

export function stripLyberPrefix(modelId: string): string {
  return modelId.startsWith('lyber/') ? modelId.slice('lyber/'.length) : modelId
}

export function ensureLyberPrefix(modelId: string): string {
  return modelId.startsWith('lyber/') ? modelId : `lyber/${modelId}`
}

/**
 * OpenAI-compatible adapter for Lyber (`https://api.lyber.ai/v1`).
 *
 * Translates Shipyard's pin-only `lyber/<checkpoint>` namespace to Lyber's bare
 * wire checkpoint id, captures `x-lyber-model` response headers when stamped by
 * Lyber's router, and refuses silent model substitution.
 */
export function createLyberProvider(options: LyberProviderOptions = {}): LLMProvider {
  const apiKey = options.apiKey ?? process.env.LYBER_API_KEY
  if (!apiKey) {
    throw new Error('[shipyard-inference] Lyber requires `apiKey` (or LYBER_API_KEY).')
  }

  let lastLyberModelHeader: string | undefined
  const baseFetch = options.fetch ?? globalThis.fetch
  const capturingFetch: typeof fetch = async (input, init) => {
    const res = await baseFetch(input, init)
    const stamped = res.headers.get('x-lyber-model')?.trim()
    if (stamped) lastLyberModelHeader = stamped
    return res
  }

  const defaultCatalogId = options.defaultModel ?? LYBER_MODELS[0]!.model
  const inner = new OpenAIProvider({
    apiKey,
    baseURL: options.baseURL ?? LYBER_BASE_URL,
    defaultModel: stripLyberPrefix(defaultCatalogId),
    fetch: capturingFetch,
  })

  const assertServedMatchesRequested = (requestedWire: string, servedRaw: string | undefined): string => {
    const servedWire = servedRaw ? stripLyberPrefix(servedRaw.trim()) : requestedWire
    if (servedWire.toLowerCase() !== requestedWire.toLowerCase()) {
      throw new Error(
        `[shipyard-inference] Lyber substituted model '${servedWire}' for pinned '${requestedWire}'; substitution is refused.`,
      )
    }
    return ensureLyberPrefix(servedWire)
  }

  return {
    async chat(params: LLMChatParams, opts?: LLMStreamOptions): Promise<LLMResponse> {
      lastLyberModelHeader = undefined
      const requestedCatalog = params.model ?? defaultCatalogId
      const wireModel = stripLyberPrefix(requestedCatalog)
      const res = await inner.chat({ ...params, model: wireModel }, opts)
      const verifiedModel = assertServedMatchesRequested(
        wireModel,
        lastLyberModelHeader ?? res.model,
      )
      return { ...res, model: verifiedModel }
    },

    async chatOnce(params: LLMChatParams, opts?: LLMStreamOptions): Promise<LLMResponse> {
      lastLyberModelHeader = undefined
      const requestedCatalog = params.model ?? defaultCatalogId
      const wireModel = stripLyberPrefix(requestedCatalog)
      const res = await inner.chatOnce({ ...params, model: wireModel }, opts)
      const verifiedModel = assertServedMatchesRequested(
        wireModel,
        lastLyberModelHeader ?? res.model,
      )
      return { ...res, model: verifiedModel }
    },

    async *chatStream(
      params: LLMChatParams,
      opts?: LLMStreamOptions,
    ): AsyncIterable<LLMStreamEvent> {
      lastLyberModelHeader = undefined
      const requestedCatalog = params.model ?? defaultCatalogId
      const wireModel = stripLyberPrefix(requestedCatalog)
      for await (const event of inner.chatStream({ ...params, model: wireModel }, opts)) {
        if (event.type === 'done') {
          const verifiedModel = assertServedMatchesRequested(
            wireModel,
            lastLyberModelHeader ?? event.response.model,
          )
          yield {
            ...event,
            response: { ...event.response, model: verifiedModel },
          }
        } else {
          yield event
        }
      }
    },
  }
}

/**
 * Return a routable Lyber candidate ONLY when BOTH `LYBER_API_KEY` is present
 * AND `LYBER_ENABLED=1` is explicitly set (policy gate: requires written ToS
 * confirmation + owner approval on the uncensored pin-only lane before going live).
 */
export function createLyberCandidate(
  env: NodeJS.ProcessEnv = process.env,
): ProviderCandidate | undefined {
  if (!env.LYBER_API_KEY || env.LYBER_ENABLED !== '1') return undefined
  return {
    id: 'lyber',
    provider: createLyberProvider({ apiKey: env.LYBER_API_KEY }),
    models: LYBER_MODELS,
  }
}
