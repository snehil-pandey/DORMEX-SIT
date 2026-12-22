# Deployment & Hosting Architecture

Dormex maintains **strict separation** between **documentation hosting**, **frontend application hosting**, and **backend/database infrastructure**.

> **Zero Interference Guarantee**: Documentation publishing runs exclusively in `.github/workflows/deploy-docs.yml` targeting **GitHub Pages** (`/docs/`). It **never** builds the Dormex app, **never** touches Vercel, **never** deploys backend services, **never** connects to MongoDB Atlas, and **never** runs migrations.

---

## 1. Hosting Separation Matrix

| Layer | Host / Platform | Trigger / Workflow | Path / URL | Current Status |
| :--- | :--- | :--- | :--- | :--- |
| **Documentation Site ONLY** | **GitHub Pages** | `.github/workflows/deploy-docs.yml` (on `main` docs changes + manual dispatch) | `https://snehil-pandey.github.io/DORMEX-SIT/docs/` *(once Pages is enabled on GitHub)* | Configured locally; awaiting GitHub Pages enablement |
| **Application Frontend (`dist/`)** | **Vercel** | Native Git integration (`vercel.json`) | `https://dormex-sit-five.vercel.app/` (`main`) · Preview (`staging`) | Static frontend deployed on Vercel |
| **Application Backend (`dist-server/*.mjs`)** | AI Studio Cloud Run *(current dev)* / Render, Railway, Fly.io, Docker *(planned prod)* | Provider blueprint (`render.yaml`, `railway.json`, `fly.toml`, `Dockerfile`) | Separate backend origin configured via `VITE_API_BASE_URL` | Live in AI Studio Cloud Run; independent host migration planned |
| **Database & File Storage** | **MongoDB Atlas** + **GridFS / S3** | Controlled pre-deploy migrations (`npm run migrate:prod`) | `MONGODB_URI` (server secret only) | Live in dev; isolated staging/prod clusters recommended |

---

## 2. Documentation-Only GitHub Pages Setup (Manual Steps)

Because this workspace has no GitHub admin credentials, enable GitHub Pages once on `snehil-pandey/DORMEX-SIT`:

1. Open **Repository → Settings → Pages**.
2. Under **Build and deployment → Source**, select **GitHub Actions** *(do **not** select "Deploy from a branch")*.
3. Ensure **Settings → Actions → General → Workflow permissions** uses least-privilege defaults (**Read repository contents and packages permissions**). `.github/workflows/deploy-docs.yml` explicitly requests only `contents: read` (on `build`) and `pages: write` + `id-token: write` (on `deploy`).
4. Merge the documentation PR into `main` (or trigger **Actions → Deploy Documentation (GitHub Pages) → Run workflow** manually).
5. Verify both URLs after the first green run:
   - `https://snehil-pandey.github.io/DORMEX-SIT/docs/` (full MkDocs Material documentation site)
   - `https://snehil-pandey.github.io/DORMEX-SIT/` (redirects cleanly to `./docs/`)

---

## 3. Application Deployment Details

For full backend/frontend/worker deployment instructions, provider blueprints, and operational runbooks, see:
- [Google Cloud Run Production Deployment Plan (Target Architecture)](deployment/CLOUD_RUN_PRODUCTION_PLAN.md)
- [Firebase Spark Plan Migration Audit, Feasibility & Plan](deployment/FIREBASE_SPARK_MIGRATION_PLAN.md)
- [Deployment Architecture Audit](deployment/DEPLOYMENT_ARCHITECTURE.md)
- [Environment Variables & Placement Matrix](deployment/ENVIRONMENT_VARIABLES.md)
- [Platform Configuration Guide (Vercel, Render, Atlas, GitHub, AI Studio)](deployment/PLATFORM_CONFIGURATION_GUIDE.md)
- [Production Failure Diagnosis & Troubleshooting](deployment/PRODUCTION_TROUBLESHOOTING.md)
- [Ordered Deployment Configuration Checklist](deployment/DEPLOYMENT_CHECKLIST.md)
- [Hosting & Deployment Runbook](deployment/HOSTING_AND_DEPLOYMENT.md)
- [CI/CD Engineering Architecture](CI_CD_ARCHITECTURE.md)
- [GitHub Branch Protection & Rulesets](BRANCH_PROTECTION.md)
- [Release Process](RELEASE_PROCESS.md)
