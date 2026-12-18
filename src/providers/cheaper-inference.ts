import { OpenAIProvider, type OpenAIProviderOptions } from './openai.js'

export type CheaperInferenceProviderOptions = Pick<
  OpenAIProviderOptions,
  'apiKey' | 'baseURL' | 'defaultModel' | 'defaultMaxTokens' | 'fetch'
>

/** Use Cheaper Inference's OpenAI-compatible chat endpoint with a dedicated key. */
export function createCheaperInferenceProvider(
  options: CheaperInferenceProviderOptions = {},
): OpenAIProvider {
  const apiKey = (options.apiKey ?? process.env.CHEAPER_INFERENCE_API_KEY)?.trim()
  if (!apiKey) {
    throw new Error(
      '[shipyard-inference] Cheaper Inference requires `apiKey` (or CHEAPER_INFERENCE_API_KEY).',
    )
  }

  return new OpenAIProvider({
    apiKey,
    baseURL: options.baseURL ?? 'https://api.cheaperinference.com/v1',
    defaultModel: options.defaultModel ?? 'gpt-5.4-mini',
    defaultMaxTokens: options.defaultMaxTokens,
    fetch: options.fetch,
  })
}
