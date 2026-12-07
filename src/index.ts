export * from './types.js'
export { AnthropicProvider } from './providers/anthropic.js'
export type { AnthropicProviderOptions } from './providers/anthropic.js'
export { OpenAIProvider } from './providers/openai.js'
export type { OpenAIProviderOptions } from './providers/openai.js'
export { createNousProvider } from './providers/nous.js'
export {
  createHopscotchProvider,
  createHopscotchCandidate,
  HOPSCOTCH_BASE_URL,
  HOPSCOTCH_MODELS,
} from './providers/hopscotch.js'
export type { HopscotchProviderOptions } from './providers/hopscotch.js'
export {
  createLyberProvider,
  createLyberCandidate,
  LYBER_BASE_URL,
  LYBER_MODELS,
  LYBER_CONTENT_POLICY_FAILOVER_DEFAULT,
  stripLyberPrefix,
  ensureLyberPrefix,
} from './providers/lyber.js'
export type { LyberProviderOptions } from './providers/lyber.js'
export type { NousProviderOptions } from './providers/nous.js'
export { createOpenRouterProvider } from './providers/openrouter.js'
export type { OpenRouterProviderOptions } from './providers/openrouter.js'

// Venice async video generation (MediaProvider)
export {
  VeniceVideoProvider,
  VeniceVideoError,
} from './providers/venice.js'
export type { VeniceVideoProviderOptions } from './providers/venice.js'
export {
  VENICE_VIDEO_CATALOG,
  VENICE_PREFERRED_VIDEO,
  createVeniceVideoCandidate,
} from './providers/venice-catalog.js'
export type { VeniceVideoCandidateOptions } from './providers/venice-catalog.js'

// Streaming helpers
export { collectStream, responseToStream, parseToolArguments } from './stream.js'

// Turnkey wallet-funded inference
export { createWalletInference } from './wallet.js'
export type { WalletInferenceOptions, WalletInference } from './wallet.js'

// Tender — idle-attention monetization (sponsored placements on the wait state)
export * from './tender/index.js'

// Cost-aware routing
export * from './router/index.js'

// Single sourced model catalog
export {
  CATALOG,
  CATALOG_PRICE_VERSION,
  CATALOG_PRICE_VERSION_HISTORY,
  SOURCED_CLOUD_MODELS,
  PUBLISHED_PRICING_ROWS,
  DIRECT_ANTHROPIC_MODELS,
  DIRECT_OPENAI_MODELS,
  CURATED_CATALOG_CHECKED_AT,
  catalogModelsForRoute,
  defaultZdrForRoute,
  findCatalogRow,
  toModelMetadata,
  hardwareFitForLadderModel,
} from './catalog/models.js'
export type {
  CatalogEntry,
  CatalogPriceVersionEntry,
  CatalogRoute,
  HardwareFit,
  SourcedModelRow,
  ZdrQualification,
} from './catalog/models.js'

// Typed-decision inference — System One models (TypeSafe Jev et al.)
export * from './decisions/index.js'

// x402-on-Solana payment layer
export * from './payment/index.js'

// Operator command center — the drop-in telemetry reporter + hub. Server-free
// (no hono): wire `reporter.onEvent` into any Router. The console server itself
// lives behind the `shipyard-inference/operator` subpath to keep root hono-free.
export { TelemetryHub } from './operator/hub.js'
export type { TelemetryHubOptions } from './operator/hub.js'
export { createTelemetryReporter, createInProcessReporter } from './operator/reporter.js'
export type {
  TelemetryReporter,
  TelemetryReporterOptions,
  SettlementReport,
} from './operator/reporter.js'
export { JsonlTelemetryStore, NullTelemetryStore } from './operator/store.js'
export type { TelemetryStore } from './operator/store.js'
export { readTreasuryBalance, readTreasuryBalances } from './operator/treasury.js'
export type { TreasuryConfig } from './operator/treasury.js'
export type {
  TelemetryEvent,
  StoredEvent,
  IngestPayload,
  RequestEvent,
  SettlementEvent,
  SettlementStatus,
  Overview,
  TimeseriesBucket,
  BreakdownRow,
  ErrorRow,
  FeedRow,
  BillingView,
  TreasuryBalance,
  SettlementRow,
  RoutingHealth,
  ProviderHealthRow,
} from './operator/types.js'

export { inferModelFamily, type ModelFamily } from './router/capabilities.js'
