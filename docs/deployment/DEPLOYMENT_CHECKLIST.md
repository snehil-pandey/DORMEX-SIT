# DORMEX — Ordered Production & Staging Deployment Checklist

Follow these sections in order. Use `[PLACEHOLDERS]` until your actual hosting URLs are created. **Never commit or print secret values.**

---

## 1. What to Configure Now (Prerequisites & Unblocking)

- [ ] **Verify existing services**: Check Render Dashboard to confirm whether `dormex-api` exists yet, and check MongoDB Atlas (`Database` → `Browse Collections`) to see which database name currently holds data.
- [ ] **Confirm AI Studio DB isolation**: Verify whether the AI Studio `MONGODB_URI` targets a dev DB or the same DB intended for production (do not share prod with dev).
- [ ] **Fix split-origin `credentials: 'same-origin'` bug (code PR, awaiting approval)**: Update the 79 explicit `credentials: 'same-origin'` calls across 12 frontend components so split-origin Vercel → Render requests send `dormex_session` cookies.
- [ ] **Merge docs PR & enable GitHub Pages** *(independent of app)*:
  - Push the `docs/DOCS_GUIDE.md` + `mkdocs.yml` fix to `main`.
  - `GitHub → snehil-pandey/DORMEX-SIT → Settings → Pages → Source: GitHub Actions`.
  - Verify `https://snehil-pandey.github.io/DORMEX-SIT/docs/` returns `200`.

---

## 2. What to Verify Before Deploying Backend / Frontend

- [ ] **MongoDB Atlas — Separate Staging & Production Databases**:
  - Production DB: `dormex_prod` with user `dormex_prod_app` (`readWrite` on `dormex_prod` only).
  - Staging DB: `dormex_staging` with user `dormex_staging_app` (`readWrite` on `dormex_staging` only).
  - Confirm URI paths include `/dormex_prod` or `/dormex_staging` before `?retryWrites=true&w=majority`.
- [ ] **MongoDB Atlas — Network Access**:
  - Allow Render outbound static IPs under `Security → Network Access` (or confirm temporary access strategy with strong credentials).
- [ ] **Secret Generation (Unique per Environment)**:
  - Generate **separate** 32+-byte random `SESSION_SECRET` values for Staging and Production (`openssl rand -hex 32`).
  - Optional: generate separate 16+-byte `CRON_SECRET` values if using HTTP cron triggers.
- [ ] **Optional Integrations Decision**:
  - Decide whether to leave `OBJECT_STORAGE_*` blank (recommended initially → uses built-in MongoDB GridFS `dormex_files`).
  - Decide whether to leave `GITHUB_*` blank (recommended initially → queues requests locally as `PENDING_SYNC`).
  - Decide whether to leave `DEVELOPER_ADMIN_EMAIL` / `DEVELOPER_ADMIN_PASSWORD` blank (recommended → claim ownership once via `/devographics`).

---

## 3. What to Configure When Migrating the Backend (Render + Vercel)

### Step 3A — Deploy Staging Backend (`dormex-api-staging`)
`Render → New → Web Service → snehil-pandey/DORMEX-SIT (branch: staging)`
- Build: `npm ci && npm run build` | Start: `npm run start:prod` | Health Check: `/readyz` | Plan: `starter` (always-on)
- Environment variables:
  - `NODE_ENV` = `production`
  - `APP_ENV` = `staging`
  - `APP_URL` = `[RENDER_STAGING_URL]`
  - `FRONTEND_URL` = `[VERCEL_PREVIEW_STAGING_URL]` *(stable Vercel staging alias)*
  - `MONGODB_URI` = `[ATLAS_STAGING_URI_WITH_dormex_staging]`
  - `SESSION_SECRET` = `[STAGING_SESSION_SECRET_32PLUS_CHARS]`
- Verify `GET [RENDER_STAGING_URL]/readyz` returns `200`.

### Step 3B — Configure Vercel Preview (`staging`)
`Vercel → DORMEX-SIT → Settings → Environment Variables`
- `VITE_API_BASE_URL` = `[RENDER_STAGING_URL]` (scope: **Preview**)
- Trigger redeploy of `staging` branch and run full manual QA (login, CSRF mutation, WebSocket live updates, file upload, `/dev` panels) in **Chrome and Safari**.

### Step 3C — Deploy Production Backend (`dormex-api`)
`Render → New → Web Service → snehil-pandey/DORMEX-SIT (branch: main)`
- Build: `npm ci && npm run build` | Pre-Deploy (paid plan): `npm run migrate:prod` | Start: `npm run start:prod` | Health Check: `/readyz` | Plan: `starter`
- Environment variables:
  - `NODE_ENV` = `production`
  - `APP_ENV` = `production`
  - `APP_URL` = `[RENDER_PRODUCTION_URL]`
  - `FRONTEND_URL` = `https://dormex-sit-five.vercel.app`
  - `MONGODB_URI` = `[ATLAS_PROD_URI_WITH_dormex_prod]`
  - `SESSION_SECRET` = `[PROD_SESSION_SECRET_32PLUS_CHARS]`
- Optional scheduled tasks: Add **1** Render Cron Job (`dormex-scheduler`, `*/5 * * * *`, `npm run cron:tick:prod`) with the **exact same** `NODE_ENV`, `APP_ENV`, `APP_URL`, `MONGODB_URI`, and `SESSION_SECRET` (or configure external cron hitting `POST /api/v1/internal/scheduler/tick` with `CRON_SECRET`).
- Verify `GET [RENDER_PRODUCTION_URL]/readyz` and `/api/diagnostics/mongodb` return `200`.

### Step 3D — Configure Vercel Production (`main`) & Redeploy
`Vercel → DORMEX-SIT → Settings → Environment Variables`
- `VITE_API_BASE_URL` = `[RENDER_PRODUCTION_URL]` (scope: **Production**)
- **Redeploy** Production (`Deployments → latest → ⋯ → Redeploy`) so Vite embeds the URL into `dist/`.
- Verify CORS preflight, login cookie persistence, `/ws` connection, file upload, and `/dev` console end-to-end.

### Step 3E — Enable Weekly Readiness Probe (Optional)
`GitHub → snehil-pandey/DORMEX-SIT → Settings → Secrets and variables → Actions → Variables`
- `PROD_APP_URL` = `[RENDER_PRODUCTION_URL]` *(public URL — Variable, not Secret)*.

---

## 4. What Must Remain Untouched

- Do **not** delete Google AI Studio runtime variables (`MONGODB_URI`, `APP_URL`, `PORT`, `NODE_ENV`, `K_SERVICE`) until Render staging and production are fully verified.
- Do **not** touch `deploy-docs.yml` isolation — keep GitHub Pages docs independent from Vercel/Render.
- Do **not** weaken `SameSite=None; Secure; Partitioned`, `HttpOnly`, CSRF validation, `trust proxy: 1`, or MongoDB user privileges to work around misconfiguration.
- Do **not** reuse `dormex_prod` data/credentials inside staging, CI, or AI Studio dev previews.
- Do **not** reintroduce retired `DATABASE_URL`, `APP_BASE_URL`, `CSRF_SECRET`, `GITHUB_TOKEN`, or `GITHUB_APP_TOKEN`.

---

## 5. What Can Safely Be Removed After Successful Migration

- Any temporary `0.0.0.0/0` MongoDB Atlas network access rule once Render static outbound IPs are allowlisted.
- `DEVELOPER_ADMIN_EMAIL` / `DEVELOPER_ADMIN_PASSWORD` env vars (if used) after confirming the `/devographics` Owner account works via MongoDB-stored scrypt hash.
- Unused alternative blueprints (`railway.json`, `fly.toml`) only after you commit permanently to Render.
- Legacy unused npm dependencies (`pg`, `@types/pg`, `@google/genai`) in a separate cleanup PR.

---

## 6. What Should NEVER Be Stored on Each Platform

| Platform | NEVER Store Here |
| :--- | :--- |
| **Vercel** (`Production` or `Preview`) | `MONGODB_URI`, `SESSION_SECRET`, `CRON_SECRET`, `OBJECT_STORAGE_*`, `GITHUB_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `DEVELOPER_ADMIN_PASSWORD` |
| **GitHub Actions Secrets / Variables** | Production `MONGODB_URI`, production `SESSION_SECRET`, production `OBJECT_STORAGE_*`, `GITHUB_PRIVATE_KEY`, `DEVELOPER_ADMIN_PASSWORD` |
| **Repository / Git / `.env.example` / Docs** | Any real password, URI, private key, webhook secret, session secret, or token |
| **Staging Render Service** | Production `MONGODB_URI`, production `SESSION_SECRET`, production `CRON_SECRET`, production S3 bucket keys, production `FRONTEND_URL` |
| **Google AI Studio Dev** | `VITE_API_BASE_URL` (AI Studio must stay same-origin) or production-only Atlas credentials |
