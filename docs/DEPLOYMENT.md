# Deployment & Hosting Architecture

Dormex standardizes exclusively on **Firebase + Vercel + GitHub**, maintaining strict separation between **documentation hosting**, **frontend hosting**, and **Firebase data/auth/security services**.

> **Zero Interference Guarantee**: Documentation publishing runs exclusively in `.github/workflows/deploy-docs.yml` targeting **GitHub Pages** (`/docs/`). It **never** builds the Dormex app, **never** touches Vercel, and **never** deploys Firebase rules.

---

## 1. Hosting Separation Matrix

| Layer | Host / Platform | Trigger / Workflow | Path / URL | Current Status |
| :--- | :--- | :--- | :--- | :--- |
| **Documentation Site ONLY** | **GitHub Pages** | `.github/workflows/deploy-docs.yml` (on `main` docs changes + manual dispatch) | `https://snehil-pandey.github.io/DORMEX-SIT/docs/` *(once Pages is enabled on GitHub)* | Configured; awaiting GitHub Pages enablement |
| **Static SPA Preview & Prod** | **Firebase Hosting** | `.github/workflows/deploy-firebase-hosting.yml` (`firebase.json` `hosting` block) | `https://dormex-sit.web.app` (live) · `pr-<num>` preview channels (7d expiry) | Configured; awaits `FIREBASE_SERVICE_ACCOUNT_DORMEX_SIT` secret |
| **Full App + Serverless `/api/*`** | **Vercel** | Native Git integration (`vercel.json`) | `https://dormex-sit-five.vercel.app/` (`main`) · Preview (`staging`) | Authoritative runtime for `/api/firebase-config`, `/api/allocation/*`, `/api/admin/*`, `/api/cron/*` |
| **Database, Auth & Realtime** | **Firebase (Spark Target)** | `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `database.rules.json` | Cloud Firestore + Realtime Database + Firebase Authentication (`dormex-sit`) | Rules hardened locally; live Emulator Suite runs in GitHub Actions CI |
| **Source Control & CI/CD** | **GitHub Actions** | `.github/workflows/ci.yml` | PRs & pushes to `main`/`staging` | Firebase-independent CI (unit, security, integrity, TypeScript, lint, build & smoke checks) |

> **Important Spark Hosting Boundary**: Firebase Hosting Spark serves **static files (`dist/`) only** and cannot execute `/api/*` serverless endpoints without upgrading to Blaze + Cloud Functions. Vercel remains the authoritative runtime for all trusted `/api/*` routes.

> **Vercel TypeScript Boundary**: Frontend Vite/PWA declarations live exclusively in `src/vite-env.d.ts`, and both `tsconfig.json` and `api/tsconfig.json` omit `compilerOptions.types` so Vercel's native TypeScript 7.1.2 transpiler never throws `TS2688` when compiling `api/**/*.ts` outside the project root (`@types/node` still resolves automatically via imports).

**Explicitly Excluded Providers**: MongoDB Atlas, MongoDB, GridFS, Render, Railway, Fly.io, and Google Cloud Run are **not** part of the active DORMEX architecture.

---

## 2. Runtime Environment Variables (Zero `VITE_*`)

No `VITE_*` build-time variables are used. Public Firebase web config is delivered dynamically by `GET /api/firebase-config` from server-side environment variables:

- **Public web subset (server-read, safely returned to browser):** `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`, `FIREBASE_APP_ID`, `FIREBASE_DATABASE_URL`, `USE_FIREBASE_EMULATORS` (off in production), `FIREBASE_EMULATOR_HOST`.
- **Server-only secrets (NEVER exposed to browser):** `FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY`, `FIREBASE_ADMIN_DATABASE_URL`, `CRON_SECRET`, `APP_URL`.

---

## 3. Documentation-Only GitHub Pages Setup (Manual Steps)

Because this workspace has no GitHub admin credentials, enable GitHub Pages once on `snehil-pandey/DORMEX-SIT`:

1. Open **Repository → Settings → Pages**.
2. Under **Build and deployment → Source**, select **GitHub Actions** *(do **not** select "Deploy from a branch")*.
3. Ensure **Settings → Actions → General → Workflow permissions** uses least-privilege defaults (**Read repository contents and packages permissions**). `.github/workflows/deploy-docs.yml` explicitly requests only `contents: read` (on `build`) and `pages: write` + `id-token: write` (on `deploy`).
4. Merge the documentation PR into `main` (or trigger **Actions → Deploy Documentation (GitHub Pages) → Run workflow** manually).
5. Verify both URLs after the first green run:
   - `https://snehil-pandey.github.io/DORMEX-SIT/docs/` (full MkDocs Material documentation site)
   - `https://snehil-pandey.github.io/DORMEX-SIT/` (redirects cleanly to `./docs/`)

---

## 4. Rollback Notes

- **Firebase Hosting:** Use Firebase Console → Hosting → Release History → Roll back, or re-run `deploy-firebase-hosting.yml` from the previous known-good commit on `main`.
- **Vercel:** Promote the previous verified deployment in Vercel → Deployments → Instant Rollback.
- **Rules:** Redeploy previous `firestore.rules` / `database.rules.json` via `firebase deploy --only firestore:rules,database`.

---

## 5. Related References

- [CI/CD Workflows & Governance](CI_CD.md)
- [Database Seeding (SIT 300-Student Synthetic Dataset)](DATABASE_SEEDING.md)
- [Testing Plan](TESTING_PLAN.md)
- [Test Results](TEST_RESULTS.md)
- [Known Issues & External Blockers](KNOWN_ISSUES.md)
- [Firebase Spark Plan Migration Audit, Feasibility & Plan](deployment/FIREBASE_SPARK_MIGRATION_PLAN.md)
- [Environment Configuration Reference](ENVIRONMENT_CONFIGURATION.md)
- [CI/CD Engineering Architecture](CI_CD_ARCHITECTURE.md)
- [GitHub Branch Protection & Rulesets](BRANCH_PROTECTION.md)
- [Release Process](RELEASE_PROCESS.md)
- [Historical — Google Cloud Run Plan (Superseded)](deployment/CLOUD_RUN_PRODUCTION_PLAN.md)
