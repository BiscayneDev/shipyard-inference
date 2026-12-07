// Sample config for the shipyard-inference OpenAI-compatible gateway.
//
//   npx shipyard-gateway --config ./examples/hermes-agent/gateway.config.mjs
//
// It cost-routes across Anthropic and Nous/Hermes; point any OpenAI-compatible
// client (including Hermes Agent — see README.md) at http://localhost:8787/v1.
import {
  AnthropicProvider,
  createNousProvider,
  catalogModelsForRoute,
  costOptimized,
} from 'shipyard-inference'

/** @type {import('shipyard-inference/gateway').GatewayConfig} */
export default {
  port: 8787,
  apiKeys: [process.env.SHIPYARD_GATEWAY_KEY ?? 'dev-key'],
  strategy: costOptimized(),
  candidates: [
    {
      id: 'anthropic',
      provider: new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY }),
      models: catalogModelsForRoute('anthropic', ['claude-haiku-4-5', 'claude-sonnet-4-5']),
    },
    {
      id: 'nous',
      provider: createNousProvider({ apiKey: process.env.NOUS_API_KEY }),
      models: catalogModelsForRoute('nous', ['openai/gpt-4.1-mini']),
    },
  ],
}
