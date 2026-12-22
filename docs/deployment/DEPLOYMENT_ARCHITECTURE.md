# DORMEX — Production Deployment Architecture Audit

> **Audit Scope & Execution Boundary**: Evidence-based audit of `snehil-pandey/DORMEX-SIT` and live HTTP probes performed on `2026-12-22`. No infrastructure, dashboards, databases, secrets, or application code were modified.

---

## 1. Current State Summary by Component

| Component | Target Host / Service | Verified Evidence | Status |
| :--- | :--- | :--- | :--- |
| **Production Frontend SPA** (`dist/`) | Vercel (`https://dormex-sit-five.vercel.app/`) | `GET /` returns `200 text/html`; `GET /api/health` returns Vercel `404 NOT_FOUND`; `GET /healthz` hits SPA rewrite (`200 text/html`); deployed bundle `/assets/index-CM9tzmd3.js` compiles `getApiBaseUrl()` to `""` (`VITE_API_BASE_URL` unset) | **Deployed but misconfigured** |
| **Staging Preview Frontend** | Vercel Preview (`staging` branch) | `vite.config.ts:9-25` halts Preview builds if `VITE_API_BASE_URL` is missing/invalid; dashboard values not directly visible from repo | **Unknown / requires manual verification** |
| **Production Backend API & WS** (`dist-server/server.mjs`) | Render (`render.yaml`) — *planned*; currently **no verified public prod API** | `render.yaml` defines `dormex-api`, `dormex-worker`, `dormex-scheduler`; no URL appears in repo, Vercel bundle, or probes | **Configured but not deployed** *(verify in Render dashboard)* |
| **Live Development Backend & WS** | Google AI Studio Cloud Run (`http://127.0.0.1:3000`, `K_SERVICE` set) | `GET /healthz` returns `200 {"status":"ALIVE"}`; `GET /readyz` returns `200 {"status":"READY","activeStorageProvider":"mongodb","objectStorageProvider":"mongodb_gridfs","appliedMigrationsCount":8,"databaseLatencyMs":111}` | **Currently operational** *(development only)* |
| **Background Worker** (`dist-server/worker.mjs`) | Render Background Worker (`dormex-worker` in `render.yaml`) | Implemented (`src/worker.ts`); polls MongoDB job queue every 5 s and runs `runScheduledTick()` each minute | **Configured but not deployed** *(optional if Cron or HTTP trigger is used)* |
| **Scheduled Cron Runner** (`dist-server/cron.mjs`) | Render Cron Job (`dormex-scheduler` in `render.yaml`, `*/5 * * * *`) | Implemented (`src/cron.ts`); one-shot lease-locked tick. Alternative: `POST /api/v1/internal/scheduler/tick` with `CRON_SECRET` | **Configured but not deployed** |
| **MongoDB Atlas (Dev / AI Studio)** | MongoDB Atlas via server-injected `MONGODB_URI` | `GET http://127.0.0.1:3000/readyz` confirms connected MongoDB with 8 applied migrations and `111 ms` latency | **Currently operational** *(dev runtime)* |
| **MongoDB Atlas (Prod & Staging Separation)** | Separate Atlas DBs/users (`dormex_prod` vs. `dormex_staging`) | `src/domain/mongoAdapter.ts:1863` uses `this.client.db()` — database name is derived solely from the URI path; dashboard state not visible | **Unknown / requires manual verification** |
| **File / Object Storage** | MongoDB GridFS (`dormex_files`) default; optional S3-compatible (`OBJECT_STORAGE_*`) | AI Studio `/readyz` reports `objectStorageProvider: "mongodb_gridfs"`. Local disk storage is hard-blocked in production/staging (`src/domain/objectStorage.ts:386-392`) | **Currently operational** *(GridFS in dev)* / **Not yet configured** *(S3 optional)* |
| **WebSocket Real-Time Hub** (`/ws`) | Express `httpServer` upgrade handler (`server.ts:174-312`) | Operational on AI Studio backend; Vercel static hosting cannot terminate `/ws`; deployed bundle points `resolveWebSocketUrl('/ws')` at `wss://dormex-sit-five.vercel.app/ws` | **Deployed but misconfigured** *(prod)* / **Currently operational** *(AI Studio dev)* |
| **GitHub App & Webhook Sync** | Optional integration (`src/domain/githubIntegration.ts`) | All-or-nothing 4-var group (`GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`) + `GITHUB_WEBHOOK_SECRET`; inactive when unset (`PENDING_SYNC`) | **Not yet configured** *(optional)* |
| **CI/CD Workflows** | GitHub Actions (`.github/workflows/{ci,security,container-smoke,scheduled-maintenance}.yml`) | All jobs use ephemeral `mongo:8` replica-set containers and `permissions: read`/minimal; zero Vercel deployment duplication | **Configured** *(verify GitHub branch protection rulesets & `PROD_APP_URL` var)* |
| **Documentation Hosting** | GitHub Pages (`https://snehil-pandey.github.io/DORMEX-SIT/docs/`) via `.github/workflows/deploy-docs.yml` | Live probe returned `HTTP 404`; strictly isolated from app, Vercel, Render, and MongoDB Atlas | **Not yet configured / pending PR merge & Pages enablement** |

---

## 2. Actual vs. Target Architecture Diagram

### A. Current Broken Production Topology vs. Working AI Studio Dev Runtime

```mermaid
flowchart TB
    subgraph Prod["Current Production (BROKEN)"]
        B1["Browser"] -->|"GET / -> 200 HTML"| V1["Vercel Static SPA (dormex-sit-five.vercel.app)"]
        B1 -->|"GET/POST /api/* (VITE_API_BASE_URL is empty)"| V2["Vercel /api/* -> 404 NOT_FOUND"]
        B1 -->|"WSS /ws"| V3["Vercel (no WebSocket runtime)"]
    end

    subgraph Dev["Google AI Studio Cloud Run (OPERATIONAL DEV)"]
        B2["Browser (AI Studio Preview)"] -->|"Same-origin HTTP + HttpOnly Cookie + WS /ws"| A1["Express + Vite Dev Server (127.0.0.1:3000, K_SERVICE)"]
        A1 -->|"Server-injected MONGODB_URI"| M1["MongoDB Atlas (8 migrations, GridFS dormex_files)"]
    end

    subgraph Docs["GitHub Pages Docs (INDEPENDENT, PENDING)"]
        GH["GitHub Actions deploy-docs.yml"] -.->|"Not yet live (404)"| GP["snehil-pandey.github.io/DORMEX-SIT/docs/"]
    end
```

### B. Target Split-Origin Production & Staging Topology

```mermaid
flowchart TB
    subgraph Client["User Browsers"]
        BP["Production Browser"]
        BS["Staging / QA Browser"]
    end

    subgraph Vercel["Vercel (Static Frontend ONLY)"]
        VP["Vercel Production (main) - dormex-sit-five.vercel.app"]
        VS["Vercel Preview (staging) - [VERCEL_PREVIEW_STAGING_URL]"]
    end

    subgraph Render["Render (Persistent Node.js Services)"]
        RP["dormex-api (prod) - [RENDER_PRODUCTION_URL]"]
        RS["dormex-api-staging - [RENDER_STAGING_URL]"]
        RW["Optional: dormex-worker OR dormex-scheduler (prod)"]
    end

    subgraph Atlas["MongoDB Atlas (Isolated Databases & Users)"]
        MP["Production DB (dormex_prod) + GridFS (dormex_files)"]
        MS["Staging DB (dormex_staging) + GridFS (dormex_files)"]
    end

    subgraph Optional["Optional External Integrations"]
        S3["S3-Compatible Object Storage (OBJECT_STORAGE_*)"]
        GHA["GitHub App Issues & Webhooks (GITHUB_*)"]
    end

    BP -->|"HTTPS static SPA"| VP
    BP -->|"HTTPS /api/* + WSS /ws (HttpOnly SameSite=None; Secure; Partitioned + X-CSRF-Token)"| RP
    BS -->|"HTTPS static SPA"| VS
    BS -->|"HTTPS /api/* + WSS /ws"| RS

    RP -->|"MONGODB_URI (prod user)"| MP
    RW -->|"MONGODB_URI (prod user)"| MP
    RS -->|"MONGODB_URI (staging user)"| MS

    RP -.->|"If configured"| S3
    RP -.->|"If configured"| GHA
```

---

## 3. Hosting Separation & Unused Alternative Blueprints

| File | Provider | Status |
| :--- | :--- | :--- |
| `vercel.json` | Vercel (frontend SPA) | Active for `https://dormex-sit-five.vercel.app/`. Rewrites non-`/api/` paths to `/index.html`. |
| `render.yaml` | Render (Node.js backend blueprint) | **Preferred backend blueprint** — defines `dormex-api`, `dormex-worker`, `dormex-scheduler` (production only; needs minor fixes documented in `PLATFORM_CONFIGURATION_GUIDE.md`). |
| `Dockerfile` | Portable multi-stage `node:22-alpine` container | Used by `.github/workflows/container-smoke.yml` on PRs; suitable for any container host. |
| `railway.json` | Railway (alternative blueprint) | Present in repo, not selected as primary host. |
| `fly.toml` | Fly.io (alternative blueprint) | Present in repo, not selected as primary host. |
| `.github/workflows/deploy-docs.yml` | GitHub Pages (`/docs/`) | Strictly documentation-only. Zero overlap with Vercel, Render, or MongoDB Atlas. |

> **Legacy Dependency Note**: `package.json` still lists `pg`, `@types/pg`, and `@google/genai`, and `src/domain/envConfig.ts` explicitly rejects retired `DATABASE_URL` references. No active PostgreSQL or Gemini API code imports were found during this audit.

---

## 4. Verified Production & Staging Endpoints

| Environment | Frontend URL | Backend URL | Docs URL | Verification State |
| :--- | :--- | :--- | :--- | :--- |
| **Production (`main`)** | `https://dormex-sit-five.vercel.app/` *(verified `200`)* | `[RENDER_PRODUCTION_URL]` *(not deployed / unknown)* | `https://snehil-pandey.github.io/DORMEX-SIT/docs/` *(currently `404`)* | Frontend live, backend missing |
| **Staging (`staging`)** | `[VERCEL_PREVIEW_STAGING_URL]` *(check Vercel Deployments)* | `[RENDER_STAGING_URL]` *(not deployed / unknown)* | N/A (PRs validate only; do not publish) | Requires manual verification |
| **AI Studio Dev** | Managed preview URL (`ais-dev-...run.app`) | Same-origin Cloud Run container (`127.0.0.1:3000`) | N/A | Operational (`GET /readyz` `200`) |

---

## 5. Related Deployment Audit Guides

- [Complete Environment Variable Matrix](ENVIRONMENT_VARIABLES.md)
- [Platform-by-Platform Configuration Guide](PLATFORM_CONFIGURATION_GUIDE.md)
- [Production Failure Diagnosis & Troubleshooting](PRODUCTION_TROUBLESHOOTING.md)
- [Ordered Deployment Configuration Checklist](DEPLOYMENT_CHECKLIST.md)
- [Hosting & Deployment Runbook](HOSTING_AND_DEPLOYMENT.md)
