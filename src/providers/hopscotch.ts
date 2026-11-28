import type { ModelMetadata, ProviderCandidate } from '../router/candidates.js'
import { catalogModelsForRoute } from '../catalog/models.js'
import { OpenAIProvider } from './openai.js'

/** Hopscotch's OpenAI-compatible API endpoint. */
export const HOPSCOTCH_BASE_URL = 'https://api.hopscotchlabs.ai/v1'

/**
 * Verified Hopscotch model catalog, derived from the single sourced catalog
 * (`src/catalog/models.ts`) so per-token prices never live in two places.
 * Hopscotch expects every model in `provider/model` form.
 */
export const HOPSCOTCH_MODELS: ModelMetadata[] = catalogModelsForRoute('hopscotch')

export interface HopscotchProviderOptions {
  apiKey?: string
  baseURL?: string
  defaultModel?: string
  fetch?: typeof fetch
}

/** Construct Hopscotch through the existing OpenAI-compatible provider. */
export function createHopscotchProvider(options: HopscotchProviderOptions = {}): OpenAIProvider {
  const apiKey = options.apiKey ?? process.env.HOPSCOTCH_API_KEY
  if (!apiKey) {
    throw new Error(
      '[shipyard-inference] Hopscotch requires `apiKey` (or HOPSCOTCH_API_KEY).',
    )
  }
  return new OpenAIProvider({
    apiKey,
    baseURL: options.baseURL ?? HOPSCOTCH_BASE_URL,
    defaultModel: options.defaultModel ?? HOPSCOTCH_MODELS[0].model,
    fetch: options.fetch,
  })
}

/** Return a routable candidate only when the deployment has a Hopscotch key. */
export function createHopscotchCandidate(
  env: NodeJS.ProcessEnv = process.env,
): ProviderCandidate | undefined {
  if (!env.HOPSCOTCH_API_KEY) return undefined
  return {
    id: 'hopscotch',
    provider: createHopscotchProvider({ apiKey: env.HOPSCOTCH_API_KEY }),
    models: HOPSCOTCH_MODELS,
  }
}
