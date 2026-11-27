-- 2026-11-27: key-scope columns for api_keys (d796374, A.3) as a standalone
-- migration for EXISTING deployments. The store (src/gateway/keys.ts) selects
-- allowed_providers / allowed_models on every key read; on a table created
-- before this migration those columns do not exist, every store read fails,
-- and resolution treats the failure as a missing key — a fail-closed auth
-- outage where ALL store-backed keys 401. Apply BEFORE (or atomically with)
-- deploying any build that includes d796374.
-- Idempotent. Rollback: alter table api_keys drop column allowed_providers;
--                alter table api_keys drop column allowed_models;

alter table api_keys add column if not exists allowed_providers jsonb;
alter table api_keys add column if not exists allowed_models jsonb;
