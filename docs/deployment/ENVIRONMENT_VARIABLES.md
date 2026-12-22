# DORMEX — Complete Environment Variables Audit & Placement Matrix

> **Zero Secrets Policy**: This document lists variable names, scopes, formats, and source-code consumers only. It contains **zero** real passwords, tokens, keys, or connection strings.

Every variable below was discovered directly from `server.ts`, `src/**`, `vite.config.ts`, `scripts/**`, `tests/**`, `render.yaml`, `Dockerfile`, and `.github/workflows/**`, cross-checked against the authoritative registry in `src/domain/envConfig.ts`.

---

## 1. Master Placement Matrix

| Variable | Required? | Used by | Purpose | Correct platform | Environment |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `VITE_API_BASE_URL` | **Yes** *(for split-origin Vercel builds)* | `src/lib/apiClient.ts`, `vite.config.ts` | Build-time public backend API origin embedded into `dist/` (no trailing slash). Also drives `wss://` WebSocket URL. | **Vercel Production** & **Vercel Preview** *(never backend secret store)* | Different per env: `[RENDER_PRODUCTION_URL]` (Prod) vs `[RENDER_STAGING_URL]` (Preview) |
| `NODE_ENV` | **Yes** *(recommended explicit)* | `server.ts`, `src/domain/envConfig.ts`, `src/server/loadEnv.ts`, `src/domain/githubIntegration.ts`, `src/domain/sessionAuth.ts`, `src/domain/jobQueue.ts` | Selects `development`, `test`, or `production` behavior (strict fail-fast validation, scrypt cost 12, static serving, DB readiness check). | **Render Web Service**, **Render Worker**, **Render Cron**, **Local `.env`** | `production` on both Render Prod & Render Staging; `development` locally; `test` in CI |
| `APP_ENV` | Recommended on Staging | `src/domain/envConfig.ts`, `src/domain/repository.ts`, `src/domain/objectStorage.ts` | Distinguishes `staging` from `production` while keeping fail-fast deployed guarantees enabled on staging. | **Render Web Service**, **Render Worker**, **Render Cron** | `staging` on Staging; `production` (or unset) on Prod |
| `PORT` | Optional *(auto-injected)* | `server.ts`, `src/domain/envConfig.ts` | TCP listen port (default `3000`). Render, Cloud Run, Railway, Fly.io inject automatically. | **Render Web Service**, **Google AI Studio** *(auto-set)*, **Local `.env`** | Hosting-managed (leave unset on Render unless required) |
| `APP_URL` | **Yes** *(in prod & staging)* | `server.ts`, `src/domain/envConfig.ts`, `src/domain/sessionAuth.ts`, `src/domain/seed.ts` | Canonical public URL of the **backend** server; added to trusted Origin allowlist and runtime host metadata. | **Render Web Service**, **Render Worker**, **Render Cron**, **Google AI Studio** | Different per env: `[RENDER_PRODUCTION_URL]` (Prod) vs `[RENDER_STAGING_URL]` (Staging) |
| `FRONTEND_URL` | **Yes** *(split-origin Vercel↔Render)* | `server.ts`, `src/domain/envConfig.ts`, `src/domain/sessionAuth.ts` | Trusted SPA origin added to CORS & mutating-request `Origin` allowlist when frontend and backend live on different origins. | **Render Web Service** *(and AI Studio only if split-origin)* | Different per env: `https://dormex-sit-five.vercel.app` (Prod) vs `[VERCEL_PREVIEW_STAGING_URL]` (Staging) |
| `MONGODB_URI` | **Yes** *(prod, staging & live dev)* | `src/server/mongoConnection.ts`, `src/domain/mongoAdapter.ts`, `src/migrate.ts`, `server.ts`, `src/domain/envConfig.ts` | Sole authoritative MongoDB Atlas connection string. URI path determines the database name (`this.client.db()`). | **Render Web Service**, **Render Worker**, **Render Cron**, **Google AI Studio**, **Local `.env`** | Strictly separate DB & user for Prod (`dormex_prod`) vs Staging (`dormex_staging`) |
| `SESSION_SECRET` | **Yes** *(prod & staging)* | `src/domain/sessionAuth.ts`, `src/domain/envConfig.ts` | HMAC-SHA256 signing key for `dormex_session` cookies and domain-separated CSRF token derivation (min 32 chars). | **Render Web Service**, **Render Worker**, **Render Cron**, **Google AI Studio** *(optional in dev)* | Strictly separate high-entropy secrets for Prod vs Staging (identical across services in *same* env) |
| `CRON_SECRET` | Optional *(required only for HTTP cron trigger)* | `server.ts`, `src/domain/envConfig.ts` | Authenticates `POST /api/v1/internal/scheduler/tick` via `Authorization: Bearer` or `X-Cron-Secret` (min 16 chars). | **Render Web Service** *(and external scheduler caller, e.g. GitHub Actions Secret, if used)* | Separate per env; unused if running Render Cron CLI (`cron.mjs`) directly |
| `OBJECT_STORAGE_ENDPOINT` | Optional *(all-or-nothing group)* | `src/domain/objectStorage.ts`, `src/domain/envConfig.ts` | S3-compatible endpoint URL (AWS S3, Cloudflare R2, DigitalOcean Spaces, Backblaze B2, MinIO). | **Render Web Service** *(and Worker if processing files)* | Separate bucket/prefix per env; leave **all 4** blank to use MongoDB GridFS |
| `OBJECT_STORAGE_BUCKET` | Optional *(all-or-nothing group)* | `src/domain/objectStorage.ts`, `src/domain/envConfig.ts` | Bucket identifier for S3-compatible uploads. | **Render Web Service** | Separate bucket for Prod vs Staging |
| `OBJECT_STORAGE_REGION` | Optional *(defaults to `auto`)* | `src/domain/objectStorage.ts`, `src/domain/envConfig.ts` | AWS SigV4 signing region (`auto` for Cloudflare R2, `ap-south-1` / `us-east-1` for S3). | **Render Web Service** | Same or per bucket region |
| `OBJECT_STORAGE_ACCESS_KEY_ID` | Optional *(all-or-nothing group)* | `src/domain/objectStorage.ts`, `src/domain/envConfig.ts` | S3-compatible access key ID (server-only). | **Render Web Service** | Separate least-privilege key per env |
| `OBJECT_STORAGE_SECRET_ACCESS_KEY` | Optional *(all-or-nothing group)* | `src/domain/objectStorage.ts`, `src/domain/envConfig.ts` | S3-compatible secret access key (server-only). | **Render Web Service** | Separate least-privilege key per env |
| `GITHUB_REPOSITORY` | Optional *(all-or-nothing 4-var group)* | `src/domain/githubIntegration.ts`, `server.ts`, `src/domain/envConfig.ts` | Target `owner/repo` for institutional request issue creation. | **Render Web Service** *(and Worker if running `GITHUB_REQUEST_SYNC`)* | **Do not** point staging at prod issue queue |
| `GITHUB_APP_ID` | Optional *(all-or-nothing 4-var group)* | `src/domain/githubIntegration.ts`, `src/domain/envConfig.ts` | Numeric GitHub App ID for RS256 App JWTs. | **Render Web Service** *(and Worker)* | Separate app/installation recommended for staging |
| `GITHUB_PRIVATE_KEY` | Optional *(all-or-nothing 4-var group)* | `src/domain/githubIntegration.ts`, `src/domain/envConfig.ts` | RSA PEM private key (raw multi-line or `\n`-escaped). | **Render Web Service** *(and Worker)* | Secret; never store in frontend or CI |
| `GITHUB_APP_INSTALLATION_ID` | Optional *(all-or-nothing 4-var group)* | `src/domain/githubIntegration.ts`, `server.ts`, `src/domain/envConfig.ts` | Numeric installation ID for short-lived installation token exchange. | **Render Web Service** *(and Worker)* | Separate per installation |
| `GITHUB_WEBHOOK_SECRET` | Optional *(required for inbound webhooks)* | `src/domain/githubIntegration.ts`, `src/server/v1Routes.ts`, `src/domain/envConfig.ts` | HMAC-SHA256 secret (min 16 chars) verifying `X-Hub-Signature-256` on GitHub webhook deliveries. | **Render Web Service** | Separate per env |
| `DEVELOPER_ADMIN_EMAIL` | Optional *(prefer `/devographics` Owner Claim)* | `src/domain/sessionAuth.ts`, `src/domain/envConfig.ts` | Bootstrap Platform Owner email; must be paired with `DEVELOPER_ADMIN_PASSWORD` or both omitted. | **Render Web Service** *(bootstrap only)* | Prefer omitting after Owner Claim is completed |
| `DEVELOPER_ADMIN_PASSWORD` | Optional *(prefer `/devographics` Owner Claim)* | `src/domain/sessionAuth.ts`, `src/domain/envConfig.ts` | Bootstrap password (min 12 chars in prod) or salted `scrypt:<saltHex>:<hashHex>` hash. | **Render Web Service** *(bootstrap only)* | Secret; remove after initial claim if unused |
| `MONGODB_TEST_URI` | Optional *(test runners only)* | `src/domain/mongoIntegration.test.ts`, `scripts/ci/smoke-prod-bundle.ts`, `src/domain/envConfig.ts` | Dedicated test cluster URI targeting isolated `dormex_test_*` databases. Never used in prod/staging. | **Local `.env`** / **GitHub Actions** *(currently CI spins up ephemeral `mongo:8` container instead)* | Test only |
| `PROD_APP_URL` | Optional *(monitoring only)* | `.github/workflows/scheduled-maintenance.yml:37-40` | Public base URL probed weekly (`GET /healthz`, `GET /readyz`). | **GitHub Actions Variables** *(non-secret)* | Set to `[RENDER_PRODUCTION_URL]` once live |
| `DISABLE_HMR` | Optional *(dev containers only)* | `vite.config.ts:131-133`, `server.ts:4028`, `tests/e2e/dormex.e2e.ts` | Disables Vite HMR and file watching (`true` / `false`). | **Google AI Studio** / **Local `.env`** | Dev/test only (never needed in prod) |
| `ALLOW_MONGODB_URI_TEST_FALLBACK` | Optional *(local test opt-in)* | `src/domain/mongoIntegration.test.ts:621` | When set to `1`, allows integration tests to fall back to `MONGODB_URI`. **Never set in CI or prod.** | **Local `.env`** *(rare opt-in)* | Test only |
| `SMOKE_MONGODB_URI` / `SMOKE_PORT` | Optional *(CI smoke script)* | `scripts/ci/smoke-prod-bundle.ts:68,86` | Overrides URI/port during `npm run smoke:prod`. | **CI / Local CLI** | Test only |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` | Optional *(local/CI E2E)* | `tests/e2e/dormex.e2e.ts:12` | Overrides Chromium binary path for Playwright. | **Local / CI** | Test only |
| `K_SERVICE`, `VERCEL`, `VERCEL_ENV`, `GITHUB_ACTIONS`, `GITHUB_REF`, `GITHUB_RUN_ID`, `GITHUB_SHA`, `NODE_TEST_CONTEXT` | Platform-injected *(read-only)* | `server.ts`, `vite.config.ts`, `src/domain/envConfig.ts`, `src/server/loadEnv.ts`, `.github/workflows/ci.yml` | Automatically injected by Cloud Run / Vercel / GitHub Actions / Node test runner. **Do not set manually.** | Platform runtime | Auto-injected |

---

## 2. Detailed Variable Notes (Secret Status, Value Origin & Failure Impact)

### Core Routing & Origin Variables
1. **`VITE_API_BASE_URL`** (`PUBLIC` — embedded in client JS bundle!)
   - **Source**: The exact HTTPS origin of your Render Web Service, e.g., `[RENDER_PRODUCTION_URL]` (Prod) and `[RENDER_STAGING_URL]` (Staging), **without** a trailing slash or `/api`.
   - **Same vs. different per env**: **Must differ** between Vercel Production and Vercel Preview.
   - **If missing/wrong**:
     - On **Vercel Production**, `vite.config.ts` does **not** fail the build — it compiles `getApiBaseUrl()` to `""`, causing every `/api/*` call to return Vercel `404 NOT_FOUND` and `/ws` to target Vercel (which cannot run WebSockets). *(Confirmed live in current production!)*
     - On **Vercel Preview**, `vite.config.ts:9-25` explicitly halts the build.
2. **`APP_URL`** (`PUBLIC config`)
   - **Source**: Canonical public URL of the **backend** service (`[RENDER_PRODUCTION_URL]` or `[RENDER_STAGING_URL]`).
   - **Same vs. different per env**: **Must differ** (`validateEnvironmentIsolation` in `src/domain/envConfig.ts:898-909` rejects collisions).
   - **If missing/wrong**: Hard startup crash in `production` or `APP_ENV=staging` (`MISSING_REQUIRED_PRODUCTION_VAR`).
   - **Important**: Even `src/worker.ts` and `src/cron.ts` call `assertValidStartupConfiguration()`, so they fail to boot if `APP_URL` is blank!
3. **`FRONTEND_URL`** (`PUBLIC config`)
   - **Source**: Exact origin of the Vercel SPA (`https://dormex-sit-five.vercel.app` on Prod; `[VERCEL_PREVIEW_STAGING_URL]` on Staging).
   - **Same vs. different per env**: **Must differ**.
   - **If missing/wrong**: Browser CORS responses omit `Access-Control-Allow-Origin` and mutating `/api/*` requests carrying cookies return `403 UNTRUSTED_ORIGIN` (`server.ts:352-375`).
4. **`NODE_ENV`** (`PUBLIC config`)
   - **Source**: Literal string `production` on Render (both Prod and Staging).
   - **If missing/wrong**: Defaults to `development` — skips strict startup validation, enables Vite dev middleware, weakens scrypt cost (`8` instead of `12`), and allows `/readyz` to report ready without MongoDB.
5. **`APP_ENV`** (`PUBLIC config`)
   - **Source**: `staging` on Staging Render service; `production` on Production Render service.
   - **If missing/wrong**: Defaults to `NODE_ENV`. Without `APP_ENV=staging`, staging loses its explicit stage label in guards.
6. **`PORT`** (`PUBLIC config`)
   - **Source**: Auto-injected by Render / Cloud Run (`10000` default on Render; `8080` on Cloud Run).
   - **If wrong**: Service fails host health-check binding. Leave unset on Render unless needed.

### Persistence & Security Secrets
7. **`MONGODB_URI`** (`SECRET` — server-only)
   - **Source**: MongoDB Atlas → **Database → Connect → Drivers** (`mongodb+srv://<user>:<password>@<cluster>.mongodb.net/<db_name>?retryWrites=true&w=majority`).
   - **Database selection**: `src/domain/mongoAdapter.ts:1863` calls `this.client.db()` with **no name argument**, so **`<db_name>` inside `MONGODB_URI` is mandatory** (`dormex_prod` vs `dormex_staging`). Omitting it silently uses `test`!
   - **Same vs. different per env**: **Must differ** (separate DB name + separate scoped Atlas user).
   - **If missing/wrong**: Hard startup crash in prod/staging; or `503` on `/readyz` and `/api/diagnostics/mongodb` (`AUTHENTICATION_FAILED`, `ATLAS_IP_ALLOWLIST_OR_TLS_ALERT`, `DNS_SRV_RESOLUTION_FAILED`).
8. **`SESSION_SECRET`** (`SECRET` — server-only)
   - **Source**: Cryptographically random string ≥ 32 chars (`openssl rand -hex 32` or Render `generateValue: true`).
   - **Same vs. different per env**: **Must differ** between Staging and Production. Within the **same** environment, `dormex-api`, `dormex-worker`, and `dormex-scheduler` must share the value (or `worker`/`cron` must at least have a valid ≥32-char value to pass `assertValidStartupConfiguration()`).
   - **If missing/wrong**: Hard startup crash in prod/staging; rotating it immediately invalidates all active browser sessions and CSRF tokens.
9. **`CRON_SECRET`** (`SECRET` — server-only)
   - **Source**: Random string ≥ 16 chars (`openssl rand -hex 24`).
   - **If missing/wrong**: `POST /api/v1/internal/scheduler/tick` returns `503 CRON_SECRET_NOT_CONFIGURED` (bearer calls) or `401 CRON_UNAUTHORIZED`. Standalone CLI `npm run cron:tick:prod` does **not** read `CRON_SECRET`.

### Optional Integration Groups (Leave ALL Unset Unless Enabled)
10. **Object Storage (`OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY`)**:
    - All-or-nothing group (except `OBJECT_STORAGE_REGION`, which defaults to `auto`). Setting only 1–3 of the 4 required vars causes a hard startup crash (`PARTIAL_OBJECT_STORAGE_CONFIG`).
    - Leaving all blank uses built-in **MongoDB GridFS (`dormex_files`)** automatically — no extra service needed!
11. **GitHub App (`GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, plus `GITHUB_WEBHOOK_SECRET`)**:
    - The 4 App vars are all-or-nothing (`PARTIAL_GITHUB_APP_CONFIG` crashes startup if partial).
    - Leaving all unset keeps institutional requests stored safely in MongoDB as `PENDING_SYNC`.
    - `GITHUB_WEBHOOK_SECRET` (min 16 chars) is required only for inbound webhook deliveries; otherwise webhooks return `503 WEBHOOK_SECRET_NOT_CONFIGURED`.
12. **Bootstrap Admin (`DEVELOPER_ADMIN_EMAIL`, `DEVELOPER_ADMIN_PASSWORD`)**:
    - Paired all-or-nothing (`PARTIAL_DEVELOPER_BOOTSTRAP_CONFIG` crashes startup if only one is set).
    - **Recommended**: Omit both and complete the one-time `/devographics` Owner Claim flow on first deployment, which stores a salted scrypt hash directly in MongoDB.

---

## 3. Obsolete & Forbidden Variables

`src/domain/envConfig.ts:825-833` emits startup warnings if any of these legacy/retired variables remain set:

| Retired Variable | Replacement / Action |
| :--- | :--- |
| `DATABASE_URL` | Retired — use `MONGODB_URI` |
| `APP_BASE_URL` | Retired — use `APP_URL` |
| `CSRF_SECRET` | Retired — derived automatically from `SESSION_SECRET` |
| `GITHUB_APP_TOKEN`, `GITHUB_TOKEN` | Retired — use GitHub App RS256 JWT vars |
| `GITHUB_BASE_BRANCH`, `GITHUB_BRANCH` | Retired — unimplemented |
