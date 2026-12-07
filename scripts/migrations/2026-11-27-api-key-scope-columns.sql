-- 2026-11-27: key-scope columns for shipyard_api_keys (d796374, A.3) as a
-- standalone migration for EXISTING deployments. SupabaseApiKeyStore
-- (src/gateway/keys.ts) defaults its table to `shipyard_api_keys` (avoiding the
-- marketplace `api_keys` table on shared Supabase projects) and selects
-- `allowed_providers` / `allowed_models` on every key read.
-- Idempotent. Rollback:
--   alter table shipyard_api_keys drop column if exists allowed_providers;
--   alter table shipyard_api_keys drop column if exists allowed_models;

alter table shipyard_api_keys add column if not exists allowed_providers jsonb;
alter table shipyard_api_keys add column if not exists allowed_models jsonb;
notify pgrst, 'reload schema';
