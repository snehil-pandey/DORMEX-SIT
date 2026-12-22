# DORMEX Environment Variable & Secret Management Reference

This document is the **single authoritative reference** for all environment variables consumed by the DORMEX codebase. It mirrors `AUTHORITATIVE_ENV_REGISTRY` in `src/domain/envConfig.ts` and `.env.example`, and is continuously verified by the **`Configuration & API Integrity Gate`** in CI.

---

## 1. Configuration Scope Separation

DORMEX enforces strict three-tier scope isolation so server credentials can never leak into frontend Vite bundles (`dist/`), API responses, or logs:

1. **Public Frontend Configuration (`PUBLIC_FRONTEND`)**: Only `VITE_API_BASE_URL`. Safe to expose inside compiled static SPA bundles strictly for split-origin hosting. Server secrets must **never** use a `VITE_` prefix.
2. **Non-Sensitive Server Configuration (`SERVER_CONFIG`)**: Runtime mode, TCP port, public host origins (`APP_URL`, `FRONTEND_URL`), object storage bucket/region endpoints, GitHub App non-secret IDs, and optional bootstrap developer email.
3. **Private Server Secrets (`SERVER_SECRET`)**: Managed exclusively via protected platform secret managers (GitHub Environment Secrets, Render Secret Env Vars, Railway Variables, Fly.io `fly secrets set`, or cloud secrets). Never committed to Git, `.env.example`, logs, or CI artifacts.

---

## 2. Authoritative Environment Variable Inventory

Every variable listed below has verified AST runtime consumers in Dormex. Disallowed legacy aliases (`DATABASE_URL`, `APP_BASE_URL`, `CSRF_SECRET`, `GITHUB_TOKEN`, `GITHUB_APP_TOKEN`, `REDIS_URL`, `EMAIL_PROVIDER_API_KEY`) are rejected by startup validation and CI.

### A. Public Frontend Configuration (Safe for Static SPA Builds)

| Exact Name | Purpose | Required / Optional | Runtime Scope | Synthetic Example Placeholder | Environments Used |
|---|---|---|---|---|---|
| `VITE_API_BASE_URL` | Public build-time API origin for split-origin SPA deployments (e.g., Vercel SPA calling a separate Node API). Required on Vercel Preview (`VERCEL_ENV=preview`) and Production (`VERCEL_ENV=production`) so Vercel never ships an empty API base URL. | Optional (Required on Vercel Preview & Production) | Client (`src/lib/apiClient.ts`, `src/domain/envConfig.ts`, `vite.config.ts`) | `https://api.dormex.example.edu` | Split-origin frontend builds |

### B. Non-Sensitive Server Configuration

| Exact Name | Purpose | Required / Optional | Runtime Scope | Synthetic Example Placeholder | Environments Used |
|---|---|---|---|---|---|
| `NODE_ENV` | Selects runtime mode (`development` \| `test` \| `production`) for fail-fast production startup checks, TLS cookies, and static serving. | Optional (Recommended in staging/prod) | Server | `production` | Development, Test, Staging, Production |
| `APP_ENV` | Optional deployment stage discriminator (`development` \| `test` \| `staging` \| `production`). When set to `staging`, enforces fail-fast required vars (`MONGODB_URI`, `SESSION_SECRET`, `APP_URL`) and disables local filesystem fallback even if `NODE_ENV` is unset. | Optional (`staging` on staging backend) | Server (`src/domain/envConfig.ts`, `repository.ts`, `objectStorage.ts`) | `staging` | Staging (optional in Production) |
| `PORT` | TCP listen port for the Express + WebSocket HTTP server. Defaults to `3000`. | Optional | Server | `3000` | All environments |
| `APP_URL` | Canonical public URL of the DORMEX server; populates trusted `Origin` allowlists and host metadata. | **Required in production & `APP_ENV=staging`**; Optional in dev/test | Server | `https://dormex.example.edu` | Staging, Production |
| `FRONTEND_URL` | Secondary trusted CORS/Origin exclusively for split-origin SPA hosting. | Optional | Server | `https://app.dormex.example.edu` | Split-origin deployments |
| `ADDITIONAL_ALLOWED_ORIGINS` | Optional comma-separated list of additional exact `http://` or `https://` frontend origins (wildcards forbidden) approved for CORS, mutating CSRF Origin checks, and WebSocket upgrades (e.g., approved Vercel preview aliases). | Optional | Server (`src/domain/envConfig.ts`, `server.ts`) | `https://staging-app.dormex.example.edu` | Split-origin deployments with approved preview origins |
| `AUTO_MIGRATE_ON_STARTUP` | Controls whether the HTTP server executes pending MongoDB migrations during startup (`true` \| `false`). Set to `false` on Cloud Run HTTP services when migrations run via a dedicated Cloud Run Job (`dist-server/migrate.mjs up`). | Optional (defaults to `true` for dev/CI compatibility) | Server (`src/domain/envConfig.ts`, `src/domain/repository.ts`) | `false` | Cloud Run production HTTP service |
| `OBJECT_STORAGE_ENDPOINT` | S3-compatible endpoint URL (AWS S3, Cloudflare R2, MinIO, etc.) for external file uploads. Falls back to MongoDB GridFS (`dormex_files`) when unset. | Conditional (`OBJECT_STORAGE_*` group) | Server | `https://s3.example.com` | Staging / Production with S3 |
| `OBJECT_STORAGE_BUCKET` | Target bucket name in S3-compatible object storage. | Conditional (`OBJECT_STORAGE_*` group) | Server | `dormex-uploads-example` | Staging / Production with S3 |
| `OBJECT_STORAGE_REGION` | Region identifier for AWS Signature V4 signing (defaults to `auto`). | Optional | Server | `auto` | Staging / Production with S3 |
| `GITHUB_REPOSITORY` | Target private GitHub repository (`owner/repo`) for institutional request issue sync. Ignored in CI unless explicit `GITHUB_APP_*` vars are configured. | Conditional (`GITHUB_APP_*` group) | Server | `example-org/dormex-ops` | Environments with GitHub issue sync |
| `GITHUB_APP_ID` | Numeric GitHub App ID embedded as `iss` in RS256 App JWTs. | Conditional (`GITHUB_APP_*` group) | Server | `123456` | Environments with GitHub issue sync |
| `GITHUB_APP_INSTALLATION_ID` | GitHub App Installation ID used to mint short-lived installation tokens. | Conditional (`GITHUB_APP_*` group) | Server | `98765432` | Environments with GitHub issue sync |
| `DEVELOPER_ADMIN_EMAIL` | Optional bootstrap Platform Developer email paired with `DEVELOPER_ADMIN_PASSWORD`. Prefer one-time `/devographics` Owner Claim when unset. | Optional | Server | `owner@dormex.example.edu` | Bootstrap only |
| `DISABLE_HMR` | Disables Vite HMR and file watching in non-production container runtimes. | Optional | Dev Container Runtime | `true` | Container dev runtime |

### C. Private Server Secrets (Hosting Secret Manager Only)

| Exact Name | Purpose | Required / Optional | Runtime Scope | Synthetic Example Placeholder | Environments Used |
|---|---|---|---|---|---|
| `MONGODB_URI` | Authoritative MongoDB Atlas connection URI (`mongodb+srv://...` or `mongodb://...`) for all operational persistence, sessions, GridFS, and migrations. | **Required in production**; Required in runtime dev | Server Secret | `mongodb+srv://user:password@cluster.example.edu/dormex` | Development, Staging, Production |
| `MONGODB_TEST_URI` | Dedicated isolated MongoDB replica set URI (`rs0`) used solely by automated integration tests and CI (`dormex_test_*` databases). Never points at production Atlas. | Optional (Mandatory in `mongo-integration` CI) | Test Runner Secret | `mongodb://127.0.0.1:27017/dormex_ci_test?replicaSet=rs0` | Local test, CI `mongo-integration` |
| `SESSION_SECRET` | High-entropy master key (>= 32 chars) signing `dormex_session` HttpOnly cookies and deriving the `dormex:csrf-subkey:v1` CSRF key. | **Required in production**; Ephemeral in dev/test | Server Secret | `<high-entropy-32-plus-char-secret>` | Staging, Production |
| `CRON_SECRET` | Shared secret (>= 16 chars) authenticating `POST /api/v1/internal/scheduler/tick` via Bearer / `X-Cron-Secret`. | Optional | Server Secret | `<high-entropy-cron-secret>` | Environments using HTTP cron triggers |
| `OBJECT_STORAGE_ACCESS_KEY_ID` | Server-side S3 access key ID for AWS Signature V4 requests. | Conditional (`OBJECT_STORAGE_*` group) | Server Secret | `<s3-access-key-id>` | Environments with S3 |
| `OBJECT_STORAGE_SECRET_ACCESS_KEY` | Server-side S3 secret key for AWS Signature V4 requests. | Conditional (`OBJECT_STORAGE_*` group) | Server Secret | `<s3-secret-access-key>` | Environments with S3 |
| `GITHUB_PRIVATE_KEY` | RSA PEM private key signing RS256 GitHub App JWTs (never static `GITHUB_TOKEN`). | Conditional (`GITHUB_APP_*` group) | Server Secret | `<pem-private-key>` | Environments with GitHub issue sync |
| `GITHUB_WEBHOOK_SECRET` | Shared HMAC-SHA256 secret verifying `X-Hub-Signature-256` payloads on `/api/webhooks/github`. | Conditional (webhooks) | Server Secret | `<high-entropy-webhook-secret>` | Environments receiving webhooks |
| `DEVELOPER_ADMIN_PASSWORD` | Bootstrap Platform Developer password or `scrypt:<saltHex>:<hashHex>` credential paired with `DEVELOPER_ADMIN_EMAIL`. | Optional (paired with `DEVELOPER_ADMIN_EMAIL`) | Server Secret | `scrypt:<saltHex>:<hashHex>` | Bootstrap only |

---

## 3. Startup Fail-Fast & Integrity Enforcement (`src/domain/envConfig.ts` + `vite.config.ts` + CI)

1. **Production & Staging Fail-Fast**: `createDormexServer()`, `src/worker.ts`, `src/cron.ts`, and `src/migrate.ts` execute `assertValidStartupConfiguration()`, failing immediately in `NODE_ENV=production` **or** `APP_ENV=staging` if `MONGODB_URI`, `SESSION_SECRET`, or `APP_URL` is missing, malformed, or uses placeholder text, and refusing local filesystem persistence (`repository.ts` & `objectStorage.ts`).
2. **Vercel API Origin Guard (`vite.config.ts`)**: During Vercel Preview and Production builds (`VERCEL=1 && (VERCEL_ENV=preview || VERCEL_ENV=production)`), Vite build fails cleanly unless `VITE_API_BASE_URL` is set to a valid `http(s)://` origin—guaranteeing Vercel never ships with missing or empty backend URLs. (Local dev and CI builds remain untouched.)
3. **Environment Isolation Helper (`validateEnvironmentIsolation`)**: Verifies that Staging and Production configurations never share `APP_URL`, `FRONTEND_URL`, `VITE_API_BASE_URL`, `MONGODB_URI`, `SESSION_SECRET`, `GITHUB_WEBHOOK_SECRET`, or `CRON_SECRET`.
4. **All-or-Nothing Conditional Groups**: Partial configuration of `OBJECT_STORAGE_*`, `GITHUB_APP_*` (excluding GitHub Actions runner ambient `GITHUB_REPOSITORY` in non-production), or `DEVELOPER_ADMIN_*` fails startup deterministically.
5. **Production Bundle Secret Check**: Vite builds (`dist/`) are scanned post-build by `npm run check:integrity:bundle` to prove zero server secret identifiers (`MONGODB_URI`, `SESSION_SECRET`, `GITHUB_PRIVATE_KEY`, etc.) appear in client assets.
6. **Developer Credential Rotation Policy**: Any credential accidentally hardcoded into code must be moved to a protected secret store via `npm run remediate:config -- --apply`, rotated immediately at the upstream provider, and scrubbed from Git history (`git filter-repo`).

---

## 4. Platform Placement Matrix (GitHub Actions vs. Vercel vs. Backend Host)

DORMEX deploys the static Vite SPA (`dist/`) via **Vercel's native Git integration** (`vercel.json`: `staging` -> Preview `VERCEL_ENV=preview`, `main` -> Production `https://dormex-sit-five.vercel.app/`) and runs the persistent Node.js backend (`server.ts`, `worker.ts`, `cron.ts`) on a separately hosted Node/container service backed by **MongoDB Atlas**.

> **Backend Hosting Transparency**: This repository ships deployment manifests for multiple providers (`render.yaml`, `fly.toml`, `railway.json`, `Dockerfile`) because the backend is hosting-provider independent. The exact live production backend provider and URL are configured externally in the Vercel/backend host dashboards and cannot be identified solely from committed repository files.

- **Vercel (Native Git Integration — Static SPA Build Only)**:
  - Requires **only** `VITE_API_BASE_URL` (Public Frontend Config — not a secret), scoped cleanly per Vercel environment:
    - **Production (`main`, `VERCEL_ENV=production`)**: canonical HTTPS origin of the production backend API.
    - **Preview (`staging`, `VERCEL_ENV=preview`)**: HTTPS origin of the **staging** backend API (enforced required by `vite.config.ts`). Must never point to production.
    - **Development (`vercel dev`)**: blank/unset for local Vite dev server proxy.
  - **Never** add `MONGODB_URI`, `SESSION_SECRET`, `CRON_SECRET`, `GITHUB_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `OBJECT_STORAGE_*`, or `DEVELOPER_ADMIN_*` to Vercel, and **never** add `VERCEL_TOKEN` / `VERCEL_ORG_ID` / `VERCEL_PROJECT_ID` to GitHub Actions.
- **Separately Hosted Node.js Backend (`staging` vs. `production` services)**:
  - Each environment runs its own isolated backend service, `APP_URL`, `FRONTEND_URL` (matching the corresponding Vercel origin), `MONGODB_URI` (isolated staging Atlas DB/cluster vs. production Atlas DB/cluster), and distinct `SESSION_SECRET` / webhook / cron secrets.
  - Set `APP_ENV=staging` on the staging backend and `NODE_ENV=production` on both staging and production backends.
- **GitHub Actions (CI Validation Only — Zero Deployment Secrets Required)**:
  - `ci.yml` (`mongo-integration` & `production-build`) and `container-smoke.yml` provision ephemeral local **`mongo:8` (`rs0`)** Docker containers inside the runner with zero Atlas credentials (`MONGODB_URI` / `STAGING_MONGODB_URI` / `PROD_MONGODB_URI` are **not** stored in GitHub Actions).
  - Automatic built-in token: `GITHUB_TOKEN` (scoped via `permissions: {}` top-level and `contents: read` / `security-events: write` per job).
  - Optional Repository Variable (non-secret): `PROD_APP_URL` only if enabling live `/healthz` + `/readyz` readiness probes in `.github/workflows/scheduled-maintenance.yml`.
- **CI Runner / Test / Platform Ambient Variables** (never set manually in production):
  - `MONGODB_TEST_URI` (set inline in `ci.yml` to `mongodb://127.0.0.1:27017/...`), `SMOKE_MONGODB_URI`, `SMOKE_PORT`, `ALLOW_MONGODB_URI_TEST_FALLBACK`, `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, `VERCEL`, `VERCEL_ENV`, `GITHUB_ACTIONS`, `NODE_TEST_CONTEXT`, `K_SERVICE`.


