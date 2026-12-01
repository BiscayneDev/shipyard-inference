/**
 * Deep store & schema parity readiness probe for Shipyard Inference.
 *
 * Queries PostgREST with `limit=0` against the exact column list each runtime
 * store (`SupabaseApiKeyStore`, `SupabaseTelemetryStore`,
 * `SupabaseProjectSpendStore`, `SupabaseConnectionLedgerStore`) reads or writes.
 *
 * - Never returns row data or secret material.
 * - Immediately catches unapplied DDL migrations (e.g. Postgres `42703` /
 *   PostgREST `PGRST204` missing column or `42P01` missing table) with HTTP 503
 *   on `GET /healthz?deep=1`.
 */

export interface StoreParityResult {
  ok: boolean
  table: string
  httpStatus: number | null
  errorCode: string | null
  latencyMs: number
}

export interface DeepHealthParityReport {
  ok: boolean
  checkedAt: string
  stores: {
    apiKeys: StoreParityResult
    telemetry: StoreParityResult
    projectSpend: StoreParityResult
    connectionBudgets: StoreParityResult
  }
}

export interface DeepHealthParityOptions {
  supabaseUrl: string
  supabaseKey: string
  apiKeysTable?: string
  telemetryTable?: string
  spendWindowsTable?: string
  connectionBudgetsTable?: string
  timeoutMs?: number
  fetch?: typeof fetch
}

const API_KEYS_COLUMNS =
  'key_hash,user_id,tenant_id,project_id,wallet,label,scopes,allowed_providers,allowed_models,key_prefix,last4,status,created_at,revoked_at'
const TELEMETRY_COLUMNS = 'at,source,kind,event'
const SPEND_WINDOWS_COLUMNS = 'project_id,window_start,spent_usd,updated_at'
const CONNECTION_BUDGETS_COLUMNS = 'key_id,budget_usd,spent_usd,reserved_usd,updated_at'

function extractPostgrestCode(rawText: string): string | null {
  if (!rawText) return null
  try {
    const parsed = JSON.parse(rawText) as { code?: unknown }
    if (typeof parsed.code === 'string' && parsed.code.trim()) {
      return parsed.code.trim().slice(0, 32)
    }
  } catch {
    // Plain-text upstream error
  }
  const match = /\b(42703|42P01|PGRST\d{3})\b/.exec(rawText)
  return match ? match[1] : 'http_error'
}

async function probeTableColumns(params: {
  baseUrl: string
  headers: Record<string, string>
  table: string
  columns: string
  timeoutMs: number
  fetchImpl: typeof fetch
}): Promise<StoreParityResult> {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), params.timeoutMs)
  try {
    const url = `${params.baseUrl}/${encodeURIComponent(params.table)}?select=${params.columns}&limit=0`
    const res = await params.fetchImpl(url, {
      method: 'GET',
      headers: params.headers,
      signal: controller.signal,
    })
    const latencyMs = Math.max(0, Date.now() - started)
    if (res.ok) {
      return {
        ok: true,
        table: params.table,
        httpStatus: res.status,
        errorCode: null,
        latencyMs,
      }
    }
    const text = await res.text().catch(() => '')
    return {
      ok: false,
      table: params.table,
      httpStatus: res.status,
      errorCode: extractPostgrestCode(text),
      latencyMs,
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      table: params.table,
      httpStatus: null,
      errorCode: isAbort ? 'timeout' : 'network_error',
      latencyMs: Math.max(0, Date.now() - started),
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function runDeepHealthParityCheck(
  opts: DeepHealthParityOptions,
): Promise<DeepHealthParityReport> {
  const baseUrl = opts.supabaseUrl.replace(/\/+$/, '') + '/rest/v1'
  const headers: Record<string, string> = {
    apikey: opts.supabaseKey,
    authorization: `Bearer ${opts.supabaseKey}`,
    accept: 'application/json',
  }
  const timeoutMs = Math.max(500, Math.min(10_000, opts.timeoutMs ?? 4_000))
  const fetchImpl = opts.fetch ?? fetch

  const apiKeysTable = opts.apiKeysTable || 'shipyard_api_keys'
  const telemetryTable = opts.telemetryTable || 'telemetry_events'
  const spendWindowsTable = opts.spendWindowsTable || 'shipyard_spend_windows'
  const connectionBudgetsTable = opts.connectionBudgetsTable || 'shipyard_connection_budgets'

  const [apiKeys, telemetry, projectSpend, connectionBudgets] = await Promise.all([
    probeTableColumns({ baseUrl, headers, table: apiKeysTable, columns: API_KEYS_COLUMNS, timeoutMs, fetchImpl }),
    probeTableColumns({ baseUrl, headers, table: telemetryTable, columns: TELEMETRY_COLUMNS, timeoutMs, fetchImpl }),
    probeTableColumns({ baseUrl, headers, table: spendWindowsTable, columns: SPEND_WINDOWS_COLUMNS, timeoutMs, fetchImpl }),
    probeTableColumns({ baseUrl, headers, table: connectionBudgetsTable, columns: CONNECTION_BUDGETS_COLUMNS, timeoutMs, fetchImpl }),
  ])

  const ok = apiKeys.ok && telemetry.ok && projectSpend.ok && connectionBudgets.ok

  return {
    ok,
    checkedAt: new Date().toISOString(),
    stores: {
      apiKeys,
      telemetry,
      projectSpend,
      connectionBudgets,
    },
  }
}
