# DORMEX Environment Variable & Secret Management Reference

This document is the **single authoritative reference** for all environment variables consumed by the DORMEX codebase. It mirrors the runtime registry and startup validator in `src/domain/envConfig.ts` and `.env.example`.

---

## 1. Configuration Scope Separation

DORMEX strictly separates configuration into three scopes so secrets can never leak into frontend bundles, client responses, or logs:

1. **Public Frontend Configuration (`PUBLIC_FRONTEND`)**: Only `VITE_API_BASE_URL`. Safe to expose in the compiled browser bundle. Zero server secrets may ever use a `VITE_` prefix.
2. **Non-Sensitive Server Configuration (`SERVER_CONFIG`)**: Runtime topology, URLs, ports, bucket/repo identifiers, and feature flags.
3. **Private Server Secrets (`SERVER_SECRET`)**: Managed exclusively via your hosting provider's encrypted secrets store (Vercel Environment Variables, Render Secret Env Vars, Railway Variables, Fly.io `fly secrets set`, or Docker runtime secrets). Never committed to Git or embedded in `.env.example`.

---

## 2. Authoritative Environment Variable Inventory

Every variable listed below has at least one verified runtime consumer in the codebase. No speculative, duplicate, or unimplemented integration variables are permitted.

### A. Public Frontend Configuration (Safe for Static SPA Builds)

| Exact Name | Purpose | Required / Optional | Consuming Modules | Secret? | Expected Format | Behavior When Missing | Required Environments |
|---|---|---|---|---|---|---|---|
| `VITE_API_BASE_URL` | Public build-time API origin embedded into the static frontend bundle strictly for split-origin hosting (e.g. Vercel SPA calling a Render/Railway/Fly API). | Optional | `src/domain/envConfig.ts`, `src/lib/apiClient.ts` | No | Valid `http://` or `https://` URL without trailing slash | Defaults to empty string (same-origin relative `/api/*` requests). | Split-origin frontend builds (Vercel) |

### B. Non-Sensitive Server Configuration

| Exact Name | Purpose | Required / Optional | Consuming Modules | Secret? | Expected Format | Behavior When Missing | Required Environments |
|---|---|---|---|---|---|---|---|
| `NODE_ENV` | Selects runtime mode for static serving, strict startup checks, fail-fast PostgreSQL enforcement, and issue metadata. | Optional | `src/domain/envConfig.ts`, `server.ts`, `src/domain/githubIntegration.ts`, `src/domain/seed.ts` | No | `development` \| `test` \| `production` | Defaults to `development`. | Recommended in `staging`/`production` (`NODE_ENV=production`) |
| `PORT` | TCP listen port for the portable HTTP/WebSocket backend server (injected automatically by Render, Railway, Fly.io, and Docker). | Optional | `src/domain/envConfig.ts`, `server.ts` | No | Integer between `1` and `65535` | Defaults to `3000`. | Optional (provider-managed) |
| `APP_URL` | Canonical public URL of the deployed DORMEX backend; populates trusted Origin allowlist and runtime host metadata. | Required in production; optional in dev/test | `src/domain/envConfig.ts`, `server.ts`, `src/domain/sessionAuth.ts`, `src/domain/seed.ts` | No | Valid `http://` or `https://` URL (e.g. `https://api.dormex.example.edu`) | Startup fails clearly in `production`. In `development`/`test`, trusts active request `Host` / `X-Forwarded-Host` and defaults display host to `http://localhost:3000`. | `staging`, `production` |
| `FRONTEND_URL` | Secondary trusted Origin strictly for split-origin deployments where the SPA is hosted separately from the API server (e.g. Vercel frontend + Render backend). | Optional | `src/domain/envConfig.ts`, `server.ts`, `src/domain/sessionAuth.ts` | No | Valid `http://` or `https://` URL | Derived automatically from `APP_URL` (same-origin deployment). | Split-origin deployments only |
| `OBJECT_STORAGE_ENDPOINT` | S3-compatible object storage endpoint URL (AWS S3, Cloudflare R2, DigitalOcean Spaces, MinIO, Backblaze B2) for durable external document and floor-plan uploads. | Conditional (Object Storage group) | `src/domain/envConfig.ts`, `src/domain/objectStorage.ts` | No | Valid `https://` (or local `http://`) endpoint URL | When all `OBJECT_STORAGE_*` vars are unset, uses PostgreSQL durable `dormex_stored_files` BYTEA storage in production (or confined local dev folder in dev). Fails startup if partially configured. | Optional (recommended for large production uploads) |
| `OBJECT_STORAGE_BUCKET` | Target bucket name in the S3-compatible object storage provider. | Conditional (Object Storage group) | `src/domain/envConfig.ts`, `src/domain/objectStorage.ts` | No | Lowercase bucket identifier | Part of all-or-nothing `OBJECT_STORAGE_*` group; fails startup if partially configured. | When `OBJECT_STORAGE_ENDPOINT` is set |
| `OBJECT_STORAGE_REGION` | Region identifier used for AWS Signature V4 signing (e.g. `us-east-1`, `auto` for Cloudflare R2). | Optional | `src/domain/envConfig.ts`, `src/domain/objectStorage.ts` | No | Region slug | Defaults to `auto`. | Optional when using S3-compatible storage |
| `GITHUB_REPOSITORY` | Target private GitHub repository (`owner/repo`) where institutional platform requests create and sync issues. | Conditional (GitHub App group) | `src/domain/envConfig.ts`, `src/domain/githubIntegration.ts`, `src/domain/seed.ts`, `server.ts` | No | `owner/repo` | If all 4 GitHub App vars are unset, requests persist locally in `PENDING_SYNC`. Startup fails if partially configured. | Any environment enabling live GitHub issue sync |
| `GITHUB_APP_ID` | Numeric GitHub App ID embedded as `iss` in 9-minute RS256 App JWTs exchanged for short-lived installation tokens. | Conditional (GitHub App group) | `src/domain/envConfig.ts`, `src/domain/githubIntegration.ts` | No | Digits only (e.g. `123456`) | Live GitHub sync stays inactive if all 4 GitHub App vars are unset. Startup fails if partially configured. | Any environment enabling live GitHub issue sync |
| `GITHUB_APP_INSTALLATION_ID` | Target GitHub App Installation ID passed to `POST /app/installations/:id/access_tokens`. | Conditional (GitHub App group) | `src/domain/envConfig.ts`, `src/domain/githubIntegration.ts`, `src/domain/seed.ts`, `server.ts` | No | Digits only | Live GitHub sync stays inactive if all 4 GitHub App vars are unset. Startup fails if partially configured. | Any environment enabling live GitHub issue sync |
| `DEVELOPER_ADMIN_EMAIL` | Optional env-based bootstrap email for `/devographics` Platform Developer login. Prefer leaving unset and using the one-time `/devographics` Owner Claim. | Optional (paired with `DEVELOPER_ADMIN_PASSWORD`) | `src/domain/envConfig.ts`, `src/domain/sessionAuth.ts` | No | Valid email address | One-time `/devographics` Owner Claim flow remains available until claimed (stores salted `scrypt` hash). Startup fails if set without password. | Optional (bootstrap only) |
| `DISABLE_HMR` | Disables Vite HMR and file watching in non-production container runtimes. | Optional | `src/domain/envConfig.ts`, `server.ts`, `vite.config.ts` | No | `true` \| `false` | HMR remains enabled in local development mode. | None (container runtime flag) |

### C. Private Server Secrets (Hosting Secret Manager Only)

| Exact Name | Purpose | Required / Optional | Consuming Modules | Secret? | Expected Format | Behavior When Missing | Required Environments |
|---|---|---|---|---|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string for the `pg` Pool adapter, versioned SQL migrations, multi-instance sessions, distributed locks, background jobs, and ACID row-locking commits. | Required in production; optional in dev/test | `src/domain/envConfig.ts`, `src/domain/postgresAdapter.ts`, `src/domain/repository.ts`, `src/domain/seed.ts` | **Yes** | `postgresql://user:pass@host:port/db` or `postgres://...` | Startup fails clearly in `production` (never falls back to ephemeral local disk). In `development`/`test`, uses local durable WAL store (`.data/dormex-authoritative-db.json`). | `staging`, `production` |
| `SESSION_SECRET` | Master secret signing `dormex_session` HttpOnly cookies (`HMAC-SHA256`) and deriving an independent domain-separated CSRF subkey (`dormex:csrf-subkey:v1`) across all instances. | Required in production; optional in dev/test | `src/domain/envConfig.ts`, `src/domain/sessionAuth.ts` | **Yes** | High-entropy string, min 32 chars (placeholder values rejected) | Startup fails clearly in `production`. In `development`/`test`, generates an ephemeral per-process 256-bit secret in memory. | `staging`, `production` |
| `CRON_SECRET` | Shared bearer/header secret (`Authorization: Bearer <CRON_SECRET>` or `X-Cron-Secret`) authenticating external platform cron jobs calling `POST /api/v1/internal/scheduler/tick`. | Optional | `src/domain/envConfig.ts`, `server.ts` | **Yes** | High-entropy string, min 16 chars (placeholder values rejected) | HTTP scheduler endpoint rejects bearer calls with `503 CRON_SECRET_NOT_CONFIGURED`; standalone CLI `npm run cron:tick:prod` continues to work directly against PostgreSQL. | Any environment invoking scheduled ticks over HTTP |
| `OBJECT_STORAGE_ACCESS_KEY_ID` | Access Key ID used to sign server-side S3-compatible PUT/GET/DELETE requests. | Conditional (Object Storage group) | `src/domain/envConfig.ts`, `src/domain/objectStorage.ts` | **Yes** | Non-placeholder S3 access key ID | Part of all-or-nothing `OBJECT_STORAGE_*` group; fails startup if partially configured. | When `OBJECT_STORAGE_ENDPOINT` is set |
| `OBJECT_STORAGE_SECRET_ACCESS_KEY` | Secret Access Key used exclusively server-side for AWS Signature V4 signing. | Conditional (Object Storage group) | `src/domain/envConfig.ts`, `src/domain/objectStorage.ts` | **Yes** | Non-placeholder S3 secret access key | Part of all-or-nothing `OBJECT_STORAGE_*` group; fails startup if partially configured. | When `OBJECT_STORAGE_ENDPOINT` is set |
| `GITHUB_PRIVATE_KEY` | RSA PEM private key used server-side to sign RS256 GitHub App JWTs for dynamic short-lived installation token minting. | Conditional (GitHub App group) | `src/domain/envConfig.ts`, `src/domain/githubIntegration.ts` | **Yes** | PEM private key (`-----BEGIN ... PRIVATE KEY-----`), raw multi-line or `\n`-escaped | Live GitHub sync stays inactive if all 4 GitHub App vars are unset. Startup fails if partially configured or invalid PEM. | Any environment enabling live GitHub issue sync |
| `GITHUB_WEBHOOK_SECRET` | Shared HMAC-SHA256 secret verified with `crypto.timingSafeEqual` against raw bytes (`X-Hub-Signature-256`) at `/api/webhooks/github` and `/api/v1/webhooks/github`. | Conditional (webhooks) | `src/domain/envConfig.ts`, `src/domain/githubIntegration.ts`, `src/server/v1Routes.ts` | **Yes** | High-entropy string, min 16 chars (placeholder values rejected) | Inbound webhook routes reject deliveries with `HTTP 503 WEBHOOK_SECRET_NOT_CONFIGURED`. | Any environment receiving GitHub webhooks |
| `DEVELOPER_ADMIN_PASSWORD` | Optional env-based bootstrap password paired with `DEVELOPER_ADMIN_EMAIL`. Prefer omitting both and completing Owner Claim once. | Optional (paired with `DEVELOPER_ADMIN_EMAIL`) | `src/domain/envConfig.ts`, `src/domain/sessionAuth.ts` | **Yes** | Min 12 chars, non-placeholder secret | One-time `/devographics` Owner Claim flow remains available until claimed. Startup fails if set without email. | Optional (bootstrap only) |

---

## 3. Startup Validation Guarantees (`src/domain/envConfig.ts`)

`createDormexServer()`, `src/worker.ts`, `src/cron.ts`, and `src/migrate.ts` all execute `assertValidStartupConfiguration()` before starting:

1. **Production Essential Enforcement**: When `NODE_ENV=production`, startup fails immediately if `DATABASE_URL`, `SESSION_SECRET`, or `APP_URL` is missing or malformed, or if PostgreSQL is unreachable (no silent local-disk fallback).
2. **All-or-Nothing Conditional Groups**:
   - Configuring any of `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ACCESS_KEY_ID`, or `OBJECT_STORAGE_SECRET_ACCESS_KEY` without the other three fails startup clearly.
   - Configuring any of `GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, or `GITHUB_APP_INSTALLATION_ID` without the other three fails startup clearly.
   - Configuring only one of `DEVELOPER_ADMIN_EMAIL` or `DEVELOPER_ADMIN_PASSWORD` fails startup clearly.
3. **Placeholder Rejection**: Placeholder values (`changeme`, `placeholder`, `your_...`, `password123`, `<...>`) are rejected at startup.
4. **Zero Secret Leakage**: Validation errors, `/healthz`, `/readyz`, and `/api/v1/developer/health` only ever expose variable names, status flags, and error codes — never raw secret values.
5. **Frontend Isolation**: Zero server secrets are prefixed with `VITE_` or exposed in `vite.config.ts`.

---

## 4. Explicitly Disallowed / Removed Variables (Do Not Configure)

The following variables have **zero active consumers** in DORMEX and must not be configured:

| Removed / Disallowed Variable | Reason |
|---|---|
| `APP_BASE_URL` | Duplicate of `APP_URL`. Consolidated onto `APP_URL`. |
| `CSRF_SECRET` | Redundant secret. CSRF signing subkey is cryptographically derived from `SESSION_SECRET` via domain-separated HMAC-SHA256 (`dormex:csrf-subkey:v1`). |
| `GITHUB_APP_TOKEN`, `GITHUB_TOKEN` | Static tokens are disallowed. Installation access tokens are minted dynamically via RS256 App JWT exchange and cached in memory only for their short lifetime. |
| `GITHUB_BASE_BRANCH`, `GITHUB_BRANCH` | Unimplemented branch/PR workflow; GitHub issue creation never takes a branch parameter. |
| `DORMEX_APP_VERSION` | Derived automatically from `package.json`. |
| `MONGODB_URI` | MongoDB adapter is not implemented (`supportsAcidTransactions: false`). |
| `REDIS_URL`, `EMAIL_PROVIDER_API_KEY` | External Redis and email provider integrations are not implemented. |

---

## 5. Minimum GitHub App Permissions

Configure the DORMEX GitHub App strictly with least-privilege permissions:

- **Repository metadata**: `Read`
- **Issues**: `Read and write`
- **Subscribed webhook events**: `Issues`
