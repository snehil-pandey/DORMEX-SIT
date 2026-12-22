# Deployment & Hosting Architecture

Dormex standardizes exclusively on **Firebase + Vercel + GitHub**, maintaining strict separation between **documentation hosting**, **frontend hosting**, and **Firebase data/auth/security services**.

> **Zero Interference Guarantee**: Documentation publishing runs exclusively in `.github/workflows/deploy-docs.yml` targeting **GitHub Pages** (`/docs/`). It **never** builds the Dormex app, **never** touches Vercel, and **never** deploys Firebase rules.

---

## 1. Hosting Separation Matrix

| Layer | Host / Platform | Trigger / Workflow | Path / URL | Current Status |
| :--- | :--- | :--- | :--- | :--- |
| **Documentation Site ONLY** | **GitHub Pages** | `.github/workflows/deploy-docs.yml` (on `main` docs changes + manual dispatch) | `https://snehil-pandey.github.io/DORMEX-SIT/docs/` *(once Pages is enabled on GitHub)* | Configured; awaiting GitHub Pages enablement |
| **Application Frontend (`dist/`)** | **Vercel** | Native Git integration (`vercel.json`) | `https://dormex-sit-five.vercel.app/` (`main`) · Preview (`staging`) | Active SPA target (no hard `VITE_API_BASE_URL` blocker) |
| **Database, Auth & Realtime** | **Firebase (Spark Target)** | `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `database.rules.json` | Cloud Firestore + Realtime Database + Firebase Authentication | Configured locally; Emulator Suite runs in GitHub Actions CI |
| **Source Control & CI/CD** | **GitHub Actions** | `.github/workflows/ci.yml` | PRs & pushes to `main`/`staging` | MongoDB-free; runs Firebase Emulator Suite & Rules tests |

**Explicitly Excluded Providers**: MongoDB Atlas, MongoDB, GridFS, Render, Railway, Fly.io, and Google Cloud Run are **not** part of the active DORMEX architecture.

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

## 3. Firebase + Vercel + GitHub Deployment References

- [Firebase Spark Plan Migration Audit, Feasibility & Plan](deployment/FIREBASE_SPARK_MIGRATION_PLAN.md)
- [Environment Configuration Reference](ENVIRONMENT_CONFIGURATION.md)
- [CI/CD Engineering Architecture](CI_CD_ARCHITECTURE.md)
- [GitHub Branch Protection & Rulesets](BRANCH_PROTECTION.md)
- [Release Process](RELEASE_PROCESS.md)
- [Historical — Google Cloud Run Plan (Superseded)](deployment/CLOUD_RUN_PRODUCTION_PLAN.md)
