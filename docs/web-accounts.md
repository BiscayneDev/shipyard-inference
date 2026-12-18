# Inference web accounts

An invited customer opens /dashboard/ and verifies their email by code. The server checks their Supabase Auth identity and current allowlist membership on each account request. A deployment key can call the inference API and read existing machine usage endpoints. It cannot administer a web-owned project. Wallet-backed keys and balances remain separate.

## Before rollout

1. Use HTTPS on one origin for the site and API. Set SHIPYARD_SITE_SUPABASE_URL, SHIPYARD_SITE_SUPABASE_ANON_KEY and SHIPYARD_SITE_ALLOWED_EMAILS. Pre-create invited users and configure the email template to include the numeric OTP ({{ .Token }}). Public signup remains disabled in this flow.
2. Configure SUPABASE_URL and SUPABASE_SERVICE_KEY for the existing project keys, telemetry and spend stores. Verify the deployed tables support project_id and project caps. Without persistence a local process loses its records on restart. Protect operator APIs with SHIPYARD_OPERATOR_TOKEN. The static operator console lives under /operator/.
3. Resolve legacy ownership before enabling access. New projects use a stable ID derived from the Auth URL and user UUID. Keep both stable. An authenticated account has one project. For an older anonymous self-serve project, independently verify ownership and set SHIPYARD_SITE_PROJECTS on every instance before the member creates new keys. Example mapping:

   ```json
   {"00000000-0000-4000-8000-000000000001":"ss_u_0000000000000001"}
   ```

   This selects an existing project. It does not merge records. Duplicate assignments fail closed. Removing a mapping re-enables legacy bearer administration for that project. Preserve mappings through rollbacks. Never infer ownership from a label, wallet string or pasted key.
4. Smoke-test an invited account on staging. Open /dashboard/#usage, verify the code, create and revoke a test key, check the reported billing day against the spend store and confirm isolation with a second account. Check sign-out in two tabs and renewal after the access cookie expires. No paid inference request is required.

## Session boundary

The browser sends same-origin HTTP-only secure cookies. Account requests require X-Shipyard-Site and mutations require a matching Origin. Exclude /api/account/* and /api/auth/* from shared caches. Redact Cookie, Set-Cookie, authorization and sign-in request bodies in request logging. Keep the existing self-serve switch off if new keys should be paused. Dashboard reads continue to work.

## Existing projects

Existing customers can open a read-only view from the dashboard, including customers without an invited email. In a shell with SHIPYARD_API_KEY set, use the dashboard’s copyable command. It sends the credential directly to the Inference host. Only the resulting code goes into the browser. Treat the code as private. It expires after five minutes and works once.

The server uses the existing OAuth code table with distinct record prefixes and atomic redemption. A separate HttpOnly session grants one hour of usage and billing access at /dashboard/project. Every read checks the original key against the project key list, including the historical user_id fallback. Revocation and closing the view end access. This view cannot list or manage keys, spend funds, link identities or change permissions. The original API management paths keep working. Verify both scoped and unscoped keys in staging.

## Clients dashboard

The read-only view at /dashboard/clients lists Auth signups separately from project activity. Each email account appears even before it has a key. Legacy projects are grouped by project ID or the original user ID. An unmatched request contributes to the unattributed group, never to an inferred owner. Provider cost is recorded usage cost, not invoice revenue. Date filters cover UTC calendar days including today.

Apply scripts/inference-directory.sql to the site Auth database. Provision approved readers separately through a trusted database session using their immutable verified Auth UUID and matching email in inference_private.readers. Never grant this role based on a project label or an application key. Delete a reader row to revoke their dashboard access on the next request. The function requires an authenticated, verified, unbanned account with a matching UUID and email. The gateway also requires current site membership. Auth service secrets stay outside the Inference runtime.

The web API returns signup and sign-in dates, project IDs, key labels and suffixes, and daily usage grouped by model and provider. It does not return key hashes, credentials, wallet addresses or prompts. No account reassignment or credential mutations are exposed.

## Owner controls

Apply scripts/inference-owner.sql to the Auth database and scripts/owner-projects.sql to the gateway database before rolling out the owner console. The migration leaves all readers read-only. Set can_manage only for the individually approved UUID and verified email in inference_private.readers. Reset it to false to revoke mutation access. The authenticated owner check runs on every write. Existing keys, identities, and project IDs are preserved.

The Clients view can name projects, create, rename and revoke keys, or set a daily chat budget in USD. A zero budget pauses new metered chat requests. Reset removes the override and restores the configured default. New keys inherit uniform project scopes and tenant ID. They do not inherit a wallet. Creation is unavailable for delegated Dock credentials and mixed or model-restricted projects. Dock connection labels remain managed by Dock. Key revocation can take up to the existing key cache TTL to propagate.

The UTC daily guard checks recorded spend before chat, messages and responses. Concurrent requests may take a project past its cap. Video and decisions are outside this guard. Uncapped accounts begin accruing spend at rollout. No prior usage is backfilled. A failed budget lookup returns 503. Existing connection reservations and settlement controls remain separate.

Retention compares the selected UTC period with the preceding equal-length period. Returning means activity in both, newly active means only the current period, and lapsed means only the previous period. These are project groupings. A label is never used to infer that two projects belong to the same business.

Channel revenue counts distinct mainnet settlements matched to an authenticated channel-close ledger entry by signature and amount. Cash margin subtracts recorded provider costs for the same period, which may include requests paid in another period. Missing or incomplete evidence suppresses margin. Deposits, standalone wallet payments, Dock budget debits, and modeled savings do not count as attributed receipts.
