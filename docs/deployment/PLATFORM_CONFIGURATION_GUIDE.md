# DORMEX — Platform-by-Platform Configuration Guide

Exact dashboard instructions for **Vercel**, **Render**, **MongoDB Atlas**, **GitHub**, and **Google AI Studio**. Use placeholders such as `[RENDER_PRODUCTION_URL]` until services exist. **Never place backend secrets in Vercel.**

---

## A. Vercel (Static Frontend ONLY)

**What `vercel.json` actually does:**
- Runs `npm ci` → `npm run build:frontend` (`vite build`) → serves `dist/`.
- Rewrites every non-`/api/`, non-`/assets/` path to `/index.html`.
- Provides **zero** backend API routes and **zero** WebSocket runtime.

### Exact Dashboard Navigation
`Vercel → DORMEX-SIT project → Settings → Environment Variables`

### Required Variables

| Key | Value | Environment Scope | Notes |
| :--- | :--- | :--- | :--- |
| `VITE_API_BASE_URL` | `[RENDER_PRODUCTION_URL]` *(e.g. `https://dormex-api.onrender.com`, no trailing slash)* | **Production** | **Currently missing!** Embedded at build time into `dist/assets/*.js`. |
| `VITE_API_BASE_URL` | `[RENDER_STAGING_URL]` *(e.g. `https://dormex-api-staging.onrender.com`, no trailing slash)* | **Preview** | Required by `vite.config.ts:9-25` (build halts without it). Must NOT equal Production URL. |

### Critical Vercel Rules
- **Redeployment is mandatory** after adding or editing `VITE_API_BASE_URL` — Vite inlines `import.meta.env.VITE_API_BASE_URL` at **build time**, not runtime (`Deployments → latest → ⋯ → Redeploy`, uncheck build cache if needed).
- **Zero backend secrets in Vercel**: Never add `MONGODB_URI`, `SESSION_SECRET`, `CRON_SECRET`, `OBJECT_STORAGE_*`, `GITHUB_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, or `DEVELOPER_ADMIN_PASSWORD` to Vercel.
- **No `VITE_` secret exposure confirmed**: Only `VITE_API_BASE_URL` is referenced anywhere in the codebase.
- **Preview URL stability**: `server.ts:342` checks exact `FRONTEND_URL` origins (no wildcard `*.vercel.app` matching). Assign a stable Vercel alias/domain for `staging` (e.g. `dormex-sit-staging.vercel.app`) and set Render Staging's `FRONTEND_URL` to that exact origin.

---

## B. Render (Persistent Node.js Backend)

### Audit of Existing `render.yaml`

Can `render.yaml` deploy as-is? **Partially — it builds and runs, but has 5 important gaps to fix before relying on it:**

1. **`SESSION_SECRET` mismatch risk**: `dormex-api` uses `generateValue: true`, while `dormex-worker` and `dormex-scheduler` use `sync: false`. If you deploy the Blueprint without manually copying `dormex-api`'s `SESSION_SECRET` into the other two services, `assertValidStartupConfiguration()` crashes both at boot.
2. **Missing `APP_ENV`**: Neither staging nor production sets `APP_ENV`.
3. **No staging Blueprint**: `render.yaml` defines only production services (`dormex-api`, `dormex-worker`, `dormex-scheduler`).
4. **Redundant worker + cron billing**: `src/worker.ts` already runs `runScheduledTick()` every minute (`src/worker.ts:48-51`). Running both `dormex-worker` (`starter` plan) AND `dormex-scheduler` (`cron` plan) duplicates scheduling (safe due to MongoDB lease locks, but unnecessary cost for an initial deployment).
   - **Recommended initial setup**: Deploy **1 Web Service** (`dormex-api`) + **either** 1 Cron Job (`dormex-scheduler` every 5 min, *or* an external/Render HTTP cron calling `POST /api/v1/internal/scheduler/tick` with `CRON_SECRET`). Add `dormex-worker` only when near-real-time background jobs (< 1 min latency) are needed.
5. **Plan limitations**:
   - Render `free` tier sleeps after inactivity (breaks WebSockets and adds 30–60 s cold-start latency) and does **not** support `preDeployCommand`.
   - Use **`starter`** (minimum always-on plan) for `dormex-api` in production. Note: `npm run start:prod` also runs pending migrations safely inside a MongoDB distributed lock (`dormex_schema_migration_lock`), so `preDeployCommand: npm run migrate:prod` is good practice on paid plans (`starter`+) but not strictly required for correctness.
   - `render.yaml` lists `DEVELOPER_ADMIN_EMAIL` / `DEVELOPER_ADMIN_PASSWORD` with `sync: false` — leave them blank/remove them if using `/devographics` Owner Claim.

### Service Verification Summary
- **Build command**: `npm ci && npm run build` — verified (`vite build && esbuild ... -> dist-server/{server,worker,cron,migrate}.mjs`).
- **Start command**: `npm run start:prod` (`node dist-server/server.mjs`) — verified.
- **Health check path**: `/readyz` — returns `200` only when MongoDB responds to `ping` and server is not draining (`503` otherwise). `/healthz` is liveness-only.
- **WebSockets**: Supported natively on Render Web Services (persistent Node.js HTTP server upgrades `/ws`).
- **Persistent disk**: **Not required** — all state uses MongoDB Atlas; files default to MongoDB GridFS (`dormex_files`). Local disk is disabled in production/staging.

### Exact Dashboard Navigation
`Render Dashboard → New → Web Service` *(or Blueprints → select `snehil-pandey/DORMEX-SIT`)* → **Service → Environment**

### Environment Variables per Render Service

#### Production Web Service (`dormex-api`)
| Key | Value / Source | Scope |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Plaintext |
| `APP_ENV` | `production` | Plaintext |
| `APP_URL` | `[RENDER_PRODUCTION_URL]` *(e.g. `https://dormex-api.onrender.com`)* | Plaintext |
| `FRONTEND_URL` | `https://dormex-sit-five.vercel.app` *(exact origin, no trailing slash)* | Plaintext |
| `MONGODB_URI` | `mongodb+srv://<prod_user>:<password>@<cluster>.mongodb.net/dormex_prod?retryWrites=true&w=majority` | **Secret** |
| `SESSION_SECRET` | Generate ≥ 32 random chars (`openssl rand -hex 32`) | **Secret** |
| `CRON_SECRET` | Optional: generate ≥ 16 random chars (only if using HTTP cron trigger) | **Secret** |
| `OBJECT_STORAGE_*` | Leave ALL unset to use MongoDB GridFS (or supply all 4 required + region) | **Secret/Config** |
| `GITHUB_*` | Leave ALL unset unless enabling live GitHub issue sync | **Secret/Config** |
| `DEVELOPER_ADMIN_EMAIL` / `DEVELOPER_ADMIN_PASSWORD` | Omit to use `/devographics` Owner Claim (or set valid email + ≥12-char password / scrypt hash) | **Secret** |

#### Staging Web Service (`dormex-api-staging`)
Same keys as above, with **strictly separate values**:
- `APP_ENV`: `staging`
- `APP_URL`: `[RENDER_STAGING_URL]`
- `FRONTEND_URL`: `[VERCEL_PREVIEW_STAGING_URL]` *(stable staging alias)*
- `MONGODB_URI`: staging user + `/dormex_staging` database
- `SESSION_SECRET`: **different** 32+-char secret from production
- `CRON_SECRET`: **different** secret if configured

#### Optional Cron Job (`dormex-scheduler`) / Optional Worker (`dormex-worker`)
- `NODE_ENV=production`, `APP_ENV=production`
- `MONGODB_URI`: same DB as its paired `dormex-api`
- `APP_URL`: same `[RENDER_PRODUCTION_URL]` *(required to pass `assertValidStartupConfiguration()`)*
- `SESSION_SECRET`: same value as its paired `dormex-api` *(required to pass `assertValidStartupConfiguration()`)*

---

## C. MongoDB Atlas

### Database & User Isolation
`src/domain/mongoAdapter.ts:1863` executes `this.client.db()` (zero arguments). Therefore **the database name in the URI path is the sole isolation switch** — omitting it silently routes traffic to `test`!

1. **Production database**: `dormex_prod` (dedicated user e.g. `dormex_prod_app`)
2. **Staging database**: `dormex_staging` (dedicated user e.g. `dormex_staging_app`)
3. **Never share** the same URI, database name, or database user between staging and production.

### Exact Dashboard Navigation (Read-Only Reference — Do Not Modify Without Approval)
1. **Create Staging User**: `MongoDB Atlas → Security → Database Access → Add New Database User`
   - Authentication: Password (strong generated secret)
   - Built-in/Specific Privileges: **Specific Privileges → `readWrite` on database `dormex_staging` ONLY** (never grant `atlasAdmin` or `readWriteAnyDatabase` to an app user).
   - Repeat separately for `dormex_prod_app` scoped to `dormex_prod` (if not already isolated).
2. **Build URIs**: `Database → Connect → Drivers → Node.js`
   - Insert `/dormex_staging` (or `/dormex_prod`) right before `?retryWrites=true&w=majority`.
   - Store **only** in the matching Render service's `MONGODB_URI` (never in Vercel or GitHub Actions).
3. **Network Access for Render**: `Security → Network Access`
   - Preferred: Restrict to **Render static outbound IP addresses** (found in `Render → dormex-api → Connect → Outbound`).
   - Temporary fallback (if your plan has dynamic egress IPs): `0.0.0.0/0` **only** with strong SCRAM passwords and least-privilege DB-scoped users (and document the trade-off).
4. **Verify Connectivity Safely (Zero Secret Exposure)**:
   - Call `GET [RENDER_PRODUCTION_URL]/readyz` → expect `200`, `"readiness": "READY"`, `"appliedMigrationsCount": 8` (or current count).
   - Call `GET [RENDER_PRODUCTION_URL]/api/diagnostics/mongodb` → returns only `configured`, `connected`, `status`, `errorCategory`, `latencyMs` (zero credentials).

---

## D. GitHub Repository & Actions

Inspected workflows: `ci.yml`, `security.yml`, `container-smoke.yml`, `scheduled-maintenance.yml`, `deploy-docs.yml`.

| Item | Location | Needed? | Notes |
| :--- | :--- | :--- | :--- |
| Application Secrets (`MONGODB_URI`, `SESSION_SECRET`, etc.) | GitHub Actions Secrets | **No — DO NOT ADD** | All CI tests spin up ephemeral `mongo:8` replica-set containers (`rs0`). Zero production credentials belong in CI. |
| `PROD_APP_URL` | `Settings → Secrets and variables → Actions → Variables` | Optional | Used by `scheduled-maintenance.yml:37-40` to probe `/healthz` and `/readyz` weekly. Set to `[RENDER_PRODUCTION_URL]` after deployment. |
| Vercel Deployment Workflows | GitHub Actions | **No** | Zero duplication — Vercel deploys natively from Git (`staging` Preview / `main` Production). |
| GitHub Pages Source | `Settings → Pages → Build and deployment → Source` | **Yes (for docs only)** | Select **GitHub Actions**. Used exclusively by `deploy-docs.yml`. |

---

## E. Google AI Studio Managed Runtime

Current status verified via `GET http://127.0.0.1:3000/readyz`: MongoDB Atlas is connected (`activeStorageProvider: "mongodb"`, `objectStorageProvider: "mongodb_gridfs"`, `appliedMigrationsCount: 8`, `databaseLatencyMs: 111`), and `K_SERVICE`, `NODE_ENV`, `PORT`, `APP_URL` are injected by Cloud Run (while `MONGODB_URI` is isolated from shell subprocesses).

| Variable in AI Studio | Keep Now? | After Render Migration |
| :--- | :--- | :--- |
| `MONGODB_URI` | **Yes — DO NOT DELETE** | Keep for AI Studio dev preview (ideally pointed to a dev/staging DB, not `dormex_prod`!) |
| `APP_URL`, `PORT`, `NODE_ENV`, `K_SERVICE` | Managed automatically | Leave untouched |
| `SESSION_SECRET` | Optional in dev | Leave untouched if set |
| `VITE_API_BASE_URL` | **Must stay unset** in AI Studio | AI Studio runs same-origin (Express + Vite together) |

> **Important**: Google AI Studio environment variables **do not synchronize** with Vercel, Render, or GitHub. Do not delete any AI Studio secret until Render production + staging are independently verified live.
