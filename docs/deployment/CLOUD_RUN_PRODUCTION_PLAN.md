# DORMEX — Production Deployment Plan on Google Cloud Run

> **STATUS: HISTORICAL — SUPERSEDED BY FIREBASE + VERCEL + GITHUB.**  
> This document is preserved solely for architectural audit history. Active DORMEX architecture uses **Firebase** (Firestore, Realtime Database, Auth, Security Rules), **Vercel** (frontend SPA), and **GitHub** (source control, Actions CI/CD, GitHub Pages docs). MongoDB Atlas, GridFS, Render, Railway, Fly.io, and Google Cloud Run have been eliminated from the application codebase.

---

## 1. Final Architecture Diagram

```mermaid
flowchart TB
    subgraph Users["End Users"]
        B["Browser (Desktop & Mobile)"]
    end

    subgraph Vercel["Vercel (Static Frontend ONLY)"]
        V["DORMEX-SIT SPA (dist/) - https://dormex-sit-five.vercel.app"]
    end

    subgraph GCP["Google Cloud Project (Number: 1012588413895, Region: asia-east1)"]
        CR["Cloud Run Service: dormex-api (minScale: 0, maxScale: 3, 1 vCPU / 512Mi, PORT 8080)"]
        SM["Secret Manager (MONGODB_URI, SESSION_SECRET, optional CRON_SECRET)"]
        AR["Artifact Registry (asia-east1-docker.pkg.dev/[PROJECT]/dormex)"]
        MJ["Cloud Run Job: dormex-migrate (explicit one-shot dist-server/migrate.mjs up)"]
        CS["Cloud Scheduler (optional, 1 job every 5-15 min -> POST /api/v1/internal/scheduler/tick)"]
        AIS["Existing AI Studio Dev Runtime (ais-dev-* — untouched, DEV ONLY)"]
    end

    subgraph Atlas["MongoDB Atlas (Existing Cluster: dormex-cluster)"]
        DB["Existing Database + GridFS (dormex_files)"]
    end

    subgraph Docs["Independent Docs Hosting"]
        GP["GitHub Pages (snehil-pandey.github.io/DORMEX-SIT/docs/)"]
    end

    B -->|"HTTPS static SPA"| V
    B -->|"HTTPS /api/* + WSS /ws (HttpOnly SameSite=None; Secure; Partitioned + X-CSRF-Token)"| CR
    CR -->|"Secret refs"| SM
    AR -->|"Container image"| CR
    AR -->|"Container image"| MJ
    CS -->|"Bearer CRON_SECRET"| CR
    CR -->|"MONGODB_URI"| DB
    MJ -->|"Explicit schema migrations"| DB
    AIS -.->|"Existing dev runtime (isolated)"| DB
```

---

## 2. Phase 1 — Verified Google Cloud Inventory & Why AI Studio Runtime Cannot Be Reused Directly

### What Was Verified Inside This Runtime
- **`gcloud` CLI**: Not installed inside this container (`NO_GCLOUD`). Live IAM, billing, Artifact Registry, Secret Manager, and Cloud Run service listings **must be inspected from Cloud Shell** (commands below).
- **Existing GCP Project Context** (verified from runtime metadata env vars, values redacted where sensitive):
  - Project number (from `APP_URL` host): **`1012588413895`**
  - Region: **`asia-east1`**
  - Managed dev service: **`ais-dev-zrtcoswhydvkp4l6ynzm3e`** (`NODE_ENV=development`, `GOOGLE_RUNTIME` set, `CLOUD_RUN_TIMEOUT_SECONDS` set, `K_REVISION` & `K_CONFIGURATION` set)
  - Shared preview URL: **`https://ais-pre-zrtcoswhydvkp4l6ynzm3e-1012588413895.asia-east1.run.app`**
- **MongoDB Atlas Connectivity**: `GET http://127.0.0.1:3000/readyz` returned `200 READY` (`activeStorageProvider: "mongodb"`, `objectStorageProvider: "mongodb_gridfs"`, `appliedMigrationsCount: 8`, `databaseLatencyMs: 111`). `MONGODB_URI` is injected strictly into the AI Studio server process and is **not** exposed to shell subprocesses — so the exact database name inside `dormex-cluster` must be confirmed in Atlas or Cloud Shell without printing credentials.

### Why You Must Create a Dedicated Production Cloud Run Service (`dormex-api`)
The existing `ais-dev-*` and `ais-pre-*` Cloud Run services are **Google AI Studio-managed development/preview runtimes**, not independently deployable production services:
1. They run the workspace dev server (`NODE_ENV=development` + Vite middleware).
2. You cannot push production container images, attach Secret Manager bindings, configure custom domains, or control autoscaling/rollbacks on them.
3. Reusing the **same Google Cloud project (`1012588413895`) and region (`asia-east1`)** avoids duplicate projects while deploying a single clean production service (`dormex-api`) running `dist-server/server.mjs`.

### Cloud Shell Inspection Commands (Run First, Read-Only)
```bash
# Resolve Project ID from verified project number 1012588413895
gcloud projects list --filter="projectNumber=1012588413895" --format="table(projectId,name,projectNumber)"

# Check enabled APIs
gcloud services list --enabled --project=[GCP_PROJECT_ID] | grep -E "run|artifactregistry|secretmanager|cloudbuild|cloudscheduler"

# List existing Cloud Run services, jobs, Artifact Registry repos, and service accounts
gcloud run services list --project=[GCP_PROJECT_ID] --region=asia-east1
gcloud run jobs list --project=[GCP_PROJECT_ID] --region=asia-east1
gcloud artifacts repositories list --project=[GCP_PROJECT_ID] --location=asia-east1
gcloud iam service-accounts list --project=[GCP_PROJECT_ID]
```

---

## 3. Code & Configuration Changes Applied in This Turn

| File | Change | Why |
| :--- | :--- | :--- |
| `src/domain/envConfig.ts` | Registered `ADDITIONAL_ALLOWED_ORIGINS` (comma-separated exact origins, rejects `*`) and `AUTO_MIGRATE_ON_STARTUP` (`true`/`false`); added `MONGODB_URI_MISSING_DB_NAME` startup warning when prod/staging URI omits `/<dbName>` | Prevents wildcard CORS, decouples migrations from HTTP cold starts, and catches accidental default `test` DB selection |
| `.env.example` | Added empty `ADDITIONAL_ALLOWED_ORIGINS=` and `AUTO_MIGRATE_ON_STARTUP=` | Keeps `.env.example` synchronized with `AUTHORITATIVE_ENV_REGISTRY` (`check:ci-config`) |
| `src/domain/mongoAdapter.ts` | Added optional `{ runMigrations?: boolean }` parameter and `loadAppliedMigrationsReadOnly()` | Allows Cloud Run HTTP containers to connect, ping, and report migration status *without* mutating schemas on cold start |
| `src/domain/repository.ts` | Honored `AUTO_MIGRATE_ON_STARTUP=false` inside `initializePersistence()` | Stops automatic migrations on every Cloud Run cold start while keeping default dev/CI behavior unchanged |
| `server.ts` | Extracted unified `buildTrustedOrigins(headers)` helper (supports `APP_URL`, `FRONTEND_URL`, `ADDITIONAL_ALLOWED_ORIGINS`, host); added strict **WebSocket upgrade `Origin` check** (`403 Forbidden`); rejected untrusted `OPTIONS` preflights (`403`); lowered `SIGTERM` force-exit timer from `15 s` to `9 s` | Blocks unauthorized cross-origin WebSocket upgrades, supports approved preview aliases safely, and exits cleanly inside Cloud Run's 10 s `SIGTERM` grace period |
| `src/lib/apiClient.ts` | Forced `credentials: 'include'` on cross-origin `/api/*` requests even if a caller passes `'same-origin'` | Prevents silent cookie stripping on Vercel → Cloud Run requests |
| 12 components (`src/components/*.tsx`, `src/components/control-plane/*.tsx`) | Replaced all **79** explicit `credentials: 'same-origin'` calls with `credentials: 'include'` | Fixes Developer Control Plane, Governance, DB Admin, Support, and Filter Bar authentication across split origins |
| `src/App.tsx` | Added `disposed` guard, bounded exponential backoff with jitter (`1s → 30s`), reset on `onopen`, and no reconnect on close code `4001` | Handles Cloud Run WebSocket timeouts/restarts safely without reconnect storms or revoked-session loops |
| `vite.config.ts` | Extended `VITE_API_BASE_URL` build guard from `preview` only to **`preview` and `production`** | Prevents Vercel Production from ever silently shipping another empty-API-base build |
| `Dockerfile` | Exposed `8080` alongside `3000` and documented Cloud Run service/job overrides | Clarifies Cloud Run `PORT=8080` and explicit migration Job invocation |
| `deploy/cloud-run/service.yaml` | Production Knative Cloud Run template (`dormex-api`, Secret Manager refs, `/readyz` startupProbe, `/healthz` livenessProbe, `minScale: 0`, `AUTO_MIGRATE_ON_STARTUP=false`) | Reproducible, zero-secret production deployment |
| `deploy/cloud-run/migrate-job.yaml` | One-shot Cloud Run Job (`dormex-migrate`, `node dist-server/migrate.mjs up`) | Explicit schema migrations independent of HTTP scaling |
| `deploy/cloud-run/cloudbuild.yaml` | Cloud Build image pipeline targeting Artifact Registry (`asia-east1`) | Zero-secret container builds |

---

## 4. Background Processing Decision (`worker.ts` vs. `cron.ts`)

| Mechanism | Recommendation | Rationale |
| :--- | :--- | :--- |
| **`src/worker.ts`** (continuous 5 s polling loop) | **Do NOT deploy initially** | Always-on polling requires a dedicated container with `cpu-throttling: false` (significant idle cost). Not justified until sub-minute async job latency is required. |
| **`src/cron.ts` / `POST /api/v1/internal/scheduler/tick`** | **Use Cloud Scheduler → HTTP POST** | **Simplest & lowest cost**: 1 Cloud Scheduler job (every 5–15 min) sends `POST [CLOUD_RUN_SERVICE_URL]/api/v1/internal/scheduler/tick` with `Authorization: Bearer <CRON_SECRET>`. Executes inside `dormex-api` with existing MongoDB distributed lease locks (`dormex_distributed_locks`), zero extra container cost! *(Free tier includes 3 Cloud Scheduler jobs/month.)* |

---

## 5. Exact Environment Variables & Placement

| Variable | Value / Format | Secret? | Where Configured |
| :--- | :--- | :--- | :--- |
| `VITE_API_BASE_URL` | `[CLOUD_RUN_SERVICE_URL]` *(Prod)* / `[STAGING_CLOUD_RUN_URL]` *(Preview)* — no trailing slash | **Public** | **Vercel** (`Production` / `Preview`) — rebuild required |
| `NODE_ENV` | `production` | No | Cloud Run `dormex-api` & `dormex-migrate` |
| `APP_ENV` | `production` *(or `staging`)* | No | Cloud Run `dormex-api` & `dormex-migrate` |
| `AUTO_MIGRATE_ON_STARTUP` | `false` | No | Cloud Run `dormex-api` (keep unset/true in dev & CI) |
| `APP_URL` | `[CLOUD_RUN_SERVICE_URL]` | No | Cloud Run `dormex-api` |
| `FRONTEND_URL` | `https://dormex-sit-five.vercel.app` | No | Cloud Run `dormex-api` |
| `ADDITIONAL_ALLOWED_ORIGINS` | Optional comma-separated exact `https://...` preview origins (NO `*`) | No | Cloud Run `dormex-api` |
| `MONGODB_URI` | `mongodb+srv://<user>:<password>@<dormex-cluster-host>/<db_name>?retryWrites=true&w=majority` | **YES** | **GCP Secret Manager** (`dormex-prod-mongodb-uri`) → `dormex-api` & `dormex-migrate` |
| `SESSION_SECRET` | Random ≥ 32 chars (`openssl rand -hex 32`) | **YES** | **GCP Secret Manager** (`dormex-prod-session-secret`) → `dormex-api` |
| `CRON_SECRET` | Optional random ≥ 16 chars (`openssl rand -hex 24`) | **YES** | **GCP Secret Manager** (`dormex-prod-cron-secret`) → `dormex-api` + Cloud Scheduler header |
| `OBJECT_STORAGE_*` | Leave ALL blank to use MongoDB GridFS (`dormex_files`) | Mixed | Optional Secret Manager |
| `GITHUB_*` | Leave ALL blank unless enabling live GitHub issue sync | Mixed | Optional Secret Manager |
| `DEVELOPER_ADMIN_EMAIL` / `PASSWORD` | Omit to use `/devographics` Owner Claim (recommended) | **YES** | Optional Secret Manager |
| `PORT` | **Do NOT set manually in Cloud Run YAML** (Cloud Run injects `8080`) | No | Auto-injected |

---

## 6. Cross-Site Cookies (`vercel.app` ↔ `run.app`) & Custom Domain Recommendation

- `https://dormex-sit-five.vercel.app` and `https://*.run.app` are **different sites** (different eTLD+1, and both are on the Public Suffix List).
- `src/domain/sessionAuth.ts:1590` already emits `HttpOnly; SameSite=None; Secure; Partitioned` (CHIPS) on HTTPS, and `server.ts:140` sets `app.set('trust proxy', 1)` — so **Chromium/Edge/Firefox** accept and send the partitioned session cookie across `fetch` and `new WebSocket('/ws')` once `credentials: 'include'` is sent (now fixed across all 79 call sites!).
- **Known Safari / WebKit caveat**: Strict cross-site tracking prevention can still block cross-site cookies on `*.vercel.app` ↔ `*.run.app`.
- **Strong Recommendation**: If you own a domain (e.g. `dormex.example.edu`), map:
  - Frontend (Vercel): `app.dormex.example.edu`
  - Backend (Cloud Run domain mapping or Load Balancer): `api.dormex.example.edu`
  Both share the same eTLD+1 (`dormex.example.edu`), making cookies **first-party** across all browsers (including Safari iOS/macOS)!

---

## 7. MongoDB Atlas (`dormex-cluster`) Requirements

- **Reuse existing `dormex-cluster`** — do NOT create another cluster and do NOT reset, rename, or delete any existing data.
- **Explicit Database Name**: `client.db()` reads the DB name from the URI path (`/<db_name>`). Confirm the existing DB name in `Atlas → Database → Browse Collections` and ensure `MONGODB_URI` ends with `/<existing_db_name>?retryWrites=true&w=majority` (the new `MONGODB_URI_MISSING_DB_NAME` startup warning catches omissions).
- **Network Access for Cloud Run (Dynamic Egress IPs)**:
  - **Option A — Safest (Static Outbound IP, Paid)**: VPC Serverless Access Connector + Cloud NAT with a reserved static external IP → allowlist only that `/32` IP in Atlas (**adds ~$15–$35/mo** for VPC Connector + Cloud NAT).
  - **Option B — Cost-Conscious (Default for Initial Launch)**: Temporary `0.0.0.0/0` in Atlas **only** with (1) a strong generated SCRAM password, (2) a least-privilege DB user scoped strictly to `readWrite` on the single DORMEX DB (never `atlasAdmin`), and (3) TLS enforced (default on `mongodb+srv://`). **Security trade-off**: any IP can attempt SCRAM authentication against the cluster endpoint, so monitor Atlas audit logs and migrate to Option A when budget permits.

---

## 8. Realistic Cost Breakdown (`asia-east1`, Approximate USD/Month)

| Option | Configuration | Est. Monthly Cost | Cold Start / Trade-off |
| :--- | :--- | :--- | :--- |
| **Option 1: Cost-Conscious Default (Recommended First)** | `dormex-api`: `minScale: 0`, `maxScale: 3`, `1 vCPU`, `512Mi`, `cpu-throttling: true`, `startup-cpu-boost: true` + 1 Cloud Scheduler job + Secret Manager (2–3 secrets) + Artifact Registry (< 0.5 GB) | **~$0–$5/mo** (mostly within GCP Free Tier at low/moderate traffic) | **~2–5 s cold start** on first request after ~15 min idle; WebSockets disconnect on scale-down/restart and auto-reconnect cleanly via `src/App.tsx` backoff |
| **Option 2: Always-On Zero Cold Start** | `dormex-api`: `minScale: 1`, `1 vCPU`, `512Mi`, `cpu-throttling: true` (CPU active during requests only) | **~$10–$18/mo** | Near-zero cold start for HTTP & WS; lower cost than always-allocated CPU |
| **Option 3: Always-On + Always-Allocated CPU** | `dormex-api`: `minScale: 1`, `1 vCPU`, `512Mi`, `cpu-throttling: false` | **~$35–$55/mo** | Needed only if you run continuous in-process background timers |
| **Optional Static Egress IP** | Serverless VPC Connector + Cloud NAT + static IP (for Atlas `/32` allowlist) | **+$15–$35/mo** | Eliminates `0.0.0.0/0` in MongoDB Atlas |
| **Vercel & GitHub Pages** | Hobby/existing plan + GitHub Pages | **$0** (on free/existing tiers) | Keep static frontend & docs separated |

*(Always verify exact current pricing in the Google Cloud Pricing Calculator for `asia-east1` before enabling `minScale: 1` or Cloud NAT.)*

---

## 9. Google Cloud Console & Manual Deployment Checklist

> **Do NOT execute deployment steps until you confirm project ID, billing, existing Atlas DB name, and cost option.**

1. **Project & Billing**: Confirm project ID for project number `1012588413895` and verify an active Billing Account is linked (`GCP Console → Billing`).
2. **Enable APIs**: `run.googleapis.com`, `artifactregistry.googleapis.com`, `secretmanager.googleapis.com`, `cloudbuild.googleapis.com` (+ `cloudscheduler.googleapis.com` if enabling scheduled ticks).
3. **Create Artifact Registry Repo**: `dormex` (Docker format, region `asia-east1`).
4. **Create Dedicated Service Account**: `dormex-api-sa@[GCP_PROJECT_ID].iam.gserviceaccount.com` with **only** `roles/secretmanager.secretAccessor` on the specific secrets below (never Editor/Owner).
5. **Create Secrets in Secret Manager** *(never commit values)*:
   - `dormex-prod-mongodb-uri` (exact `dormex-cluster` URI with explicit `/<db_name>`)
   - `dormex-prod-session-secret` (`openssl rand -hex 32`)
   - Optional: `dormex-prod-cron-secret` (`openssl rand -hex 24`)
6. **Build & Push Image**: Run `gcloud builds submit --config=deploy/cloud-run/cloudbuild.yaml --substitutions=_TAG=[GIT_SHA]`.
7. **Replace Placeholders in `deploy/cloud-run/service.yaml` & `migrate-job.yaml`**: Substitute `[GCP_PROJECT_ID]`, `[IMAGE_TAG]`, and (after first deploy) `[CLOUD_RUN_SERVICE_URL]`.
8. **Optional Explicit Migrations**: Run `dormex-migrate` only when introducing new migrations (`gcloud run jobs replace` + `execute --wait`). *(Skip for existing DB if all 8 migrations are already applied — verify read-only first!)*
9. **Deploy `dormex-api`**: `gcloud run services replace deploy/cloud-run/service.yaml --region=asia-east1`, allow unauthenticated HTTP invocation for public web API (`roles/run.invoker` for `allUsers` — endpoints still enforce session/CSRF auth!). Update `APP_URL` to the assigned `https://dormex-api-*.run.app` URL.
10. **Verify Backend Health & MongoDB**:
    - `curl -i [CLOUD_RUN_SERVICE_URL]/healthz` → `200 ALIVE`
    - `curl -i [CLOUD_RUN_SERVICE_URL]/readyz` → `200 READY`
    - `curl -i [CLOUD_RUN_SERVICE_URL]/api/diagnostics/mongodb` → `200 {"connected":true}`
    - `curl -i -X OPTIONS [CLOUD_RUN_SERVICE_URL]/api/auth/login -H "Origin: https://dormex-sit-five.vercel.app" -H "Access-Control-Request-Method: POST"` → `204` with `Access-Control-Allow-Origin: https://dormex-sit-five.vercel.app`
    - `curl -i -X OPTIONS [CLOUD_RUN_SERVICE_URL]/api/auth/login -H "Origin: https://evil.example" -H "Access-Control-Request-Method: POST"` → `403 UNTRUSTED_ORIGIN`
11. **Configure Vercel Production** *(only AFTER step 10 passes!)*:
    - `Vercel → DORMEX-SIT → Settings → Environment Variables`
    - Set `VITE_API_BASE_URL=[CLOUD_RUN_SERVICE_URL]` (scope: **Production**).
    - Redeploy Production (`Deployments → latest → ⋯ → Redeploy`).
12. **End-to-End Smoke Tests**:
    - Login, refresh page (session cookie persists), perform a mutating action (CSRF header accepted).
    - Open Developer Control Plane (`/dev`) & Governance (`/app/chief-warden/governance`) — confirms fixed `credentials: 'include'`.
    - Confirm WebSocket `/ws` connects (`101 Switching Protocols`) and reconnects after disconnect.
    - Upload & download a small file (GridFS `dormex_files`).
    - Optional: Create 1 Cloud Scheduler job targeting `POST [CLOUD_RUN_SERVICE_URL]/api/v1/internal/scheduler/tick` with `Authorization: Bearer <CRON_SECRET>`.
13. **Rollback Procedure**:
    - **Backend**: `gcloud run revisions list --service=dormex-api --region=asia-east1` → `gcloud run services update-traffic dormex-api --to-revisions=[PREV_REVISION]=100 --region=asia-east1`.
    - **Frontend**: `Vercel → Deployments → previous working deployment → Promote to Production`.
    - **Database**: Never run destructive rollback automatically; rely on MongoDB Atlas backup/PITR and explicit `npm run migrate:rollback -- --confirm-destructive-rollback` only when verified.

---

## 10. Current Blockers Requiring Your Input Before Deploying

1. **No `gcloud` CLI / GCP Admin Access in this container**: Run the Cloud Shell commands in Section 2 and share the Project ID, billing status, and existing services/repos.
2. **Atlas DB Name & Network Access**: Confirm the exact database name inside `dormex-cluster` and whether you want Option A (VPC Connector + Cloud NAT static IP) or Option B (temporary `0.0.0.0/0` + least-privilege user).
3. **Cost Choice**: Confirm `minScale: 0` (~$0–$5/mo, 2–5 s cold start) vs `minScale: 1` (~$10–$18/mo, always warm).
4. **Custom Domain Decision**: Confirm whether you'll use `vercel.app` ↔ `run.app` initially (works on Chromium; watch Safari) or map custom subdomains under one root domain.
5. **Do NOT leave AI Studio runtime affected**: Keep `ais-dev-*` untouched until `dormex-api` + Vercel Production pass every check above.
