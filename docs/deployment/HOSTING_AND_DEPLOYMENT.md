# DORMEX Hosting, Deployment & Operational Runbook

DORMEX is architected to be **hosting-provider independent** and deployable across **Vercel**, **Render**, **Railway**, **Fly.io**, and any standard **Node.js 22+** or **Docker** container platform backed by **MongoDB Atlas**.

---

## 1. Separated Deployment Architecture

| Component | Artifact / Entrypoint | Recommended Hosting | Statefulness |
|---|---|---|---|
| **Frontend SPA** | `dist/` (`npm run build:frontend`) | Vercel, Cloudflare Pages, CDN, or served by API | 100% static, stateless |
| **Backend API & WS** | `dist-server/server.mjs` (`npm run start:prod`) | Render Web Service, Railway, Fly.io `app`, Docker | Stateless (horizontally scalable, zero sticky sessions required) |
| **Background Worker** | `dist-server/worker.mjs` (`npm run worker:prod`) | Render Background Worker, Railway Worker, Fly.io `worker`, Docker | Stateless consumer backed by MongoDB lease locks |
| **Scheduled Tasks** | `dist-server/cron.mjs` (`npm run cron:tick:prod`) or `POST /api/v1/internal/scheduler/tick` | Render Cron, Railway Cron, Fly.io Scheduled Machine, GitHub Actions | Idempotent & lease-locked in MongoDB |
| **Database** | **MongoDB Atlas (`MONGODB_URI`)** | MongoDB Atlas (M0–M10+ replica set) | Sole authoritative ACID persistence (normalized collections, GridFS, shared sessions, distributed locks, migrations) |
| **File / Object Storage** | S3-compatible (`OBJECT_STORAGE_*`) or **MongoDB GridFS (`dormex_files`)** | AWS S3, Cloudflare R2, Backblaze B2, MinIO, or built-in GridFS | Durable external storage (never ephemeral local container disk in production) |

> **Retired Variable Note**: Legacy `DATABASE_URL` / PostgreSQL references are retired (`src/domain/envConfig.ts` rejects/warns on `DATABASE_URL`). `MONGODB_URI` is the sole authoritative operational database configuration.

### Key Portability & Multi-Instance Guarantees
- **No Ephemeral Disk Persistence in Staging or Production**: When `NODE_ENV=production` or `APP_ENV=staging`, startup fails immediately if `MONGODB_URI`, `SESSION_SECRET`, or `APP_URL` are missing or invalid, and `ObjectStorageService` / `repository.ts` refuse local filesystem storage.
- **Multi-Instance Shared Sessions**: `dormex_session` cookies are HMAC-SHA256 signed with `SESSION_SECRET` and verified against MongoDB `dormex_sessions` / `dormex_users` so any API replica can serve any authenticated user without sticky sessions.
- **Distributed Job & Scheduler Coordination**: Background jobs use MongoDB atomic lease locks (`dormex_distributed_locks`, `dormex_background_jobs`) with lease expiration and exponential-backoff retries.
- **Graceful Shutdown & Readiness Probes**:
  - `GET /healthz`: Liveness probe (`200` while alive, `503` once shutdown starts).
  - `GET /readyz`: Readiness probe (`200` only when persistence is reachable and not draining; `503` during drain or outage).

---

## 2. Reproducible Build, Start & Operations Commands

```bash
# 1. Install dependencies deterministically
npm ci --no-audit --no-fund

# 2. Run full local verification
npm run ci:verify

# 3. Build static frontend (dist/) and production backend bundles (dist-server/*.mjs)
npm run build
# Or independently:
npm run build:frontend   # Produces dist/
npm run build:server     # Produces dist-server/{server,worker,cron,migrate}.mjs

# 4. Run controlled MongoDB Atlas migrations pre-deploy
npm run migrate:status
npm run migrate:prod

# 5. Start production services
npm run start:prod       # HTTP API + WebSocket server on process.env.PORT (default 3000)
npm run worker:prod      # Continuous lease-locked background job processor
npm run cron:tick:prod   # One-shot lease-locked scheduled maintenance tick
```

---

## 3. Provider Deployment Configurations

- **Vercel (`/vercel.json`)**: `installCommand: "npm ci"`, `buildCommand: "npm run build:frontend"`, `outputDirectory: "dist"`, public `VITE_API_BASE_URL` for split-origin setups.
- **Render (`/render.yaml`)**: Blueprint defining `dormex-api` (`npm run migrate:prod` pre-deploy + `/readyz`), `dormex-worker`, and `dormex-scheduler` wired to `MONGODB_URI` (`sync: false`).
- **Railway (`/railway.json`)**: Nixpacks build (`npm ci && npm run build`), `npm run start:prod`, readiness check `/readyz`.
- **Fly.io (`/fly.toml` + `/Dockerfile`)**: Non-root `node:22-alpine` multi-stage build, `release_command = "node dist-server/migrate.mjs up"`, `[processes]` for `app` + `worker`, `/readyz` healthchecks.

---

## 4. Database Backups, Migrations & CI/CD Workflows

- **Authoritative Pipeline**: `.github/workflows/ci.yml` (`CI Gate`), `.github/workflows/security.yml` (`CodeQL SAST`), `.github/workflows/container-smoke.yml` (Docker container smoke verification), `.github/workflows/scheduled-maintenance.yml` (Vercel handles `staging` Preview and `main` Production deployments natively via Git integration).
- **Backup & Restore**: Use **MongoDB Atlas Cloud Backup / PITR** (`mongodump --uri="$MONGODB_URI"` / `mongorestore`) plus application-level verified checkpoints in `/dev/database`.
- **Rollback Guardrail**: `npm run migrate:rollback` refuses destructive rollbacks unless `--confirm-destructive-rollback` is explicitly supplied.
