# Known Issues & External Blockers

Transparent log of unresolved technical gaps, platform constraints, and external environment blockers.

## 1. External Environment Blockers (Not Resolvable Inside AI Studio)

| ID | Blocker | Impact | Required Manual Action |
| --- | --- | --- | --- |
| EXT-01 | No `.git` repository in workspace | Cannot create `feat/comprehensive-qa-sit-seed-cicd`, commit, push, or open/merge PR from this container | Export/sync changes into your Git clone of `snehil-pandey/DORMEX-SIT`, create branch `feat/comprehensive-qa-sit-seed-cicd`, commit, push, and open PR |
| EXT-02 | Firebase Emulator Suite removed from repository | Live Security Rules matrix assertions are no longer run automatically in CI | Manually verify role-based rule enforcement on an isolated non-production Firebase test project (`spheric-freehold-9drm3`) after deploying rules |
| EXT-03 | No live Firebase Admin service-account credentials | Cannot inspect or seed live `dormex-sit` Firestore/RTDB from this container | Run rules deploy (`firebase deploy --only firestore:rules,firestore:indexes,database`) and verified seed from an operator shell |
| EXT-04 | Missing `FIREBASE_API_KEY` in Vercel Production | `GET /api/firebase-config` cannot return a complete Firebase Web SDK config until added | Add `FIREBASE_API_KEY` in Vercel → Project Settings → Environment Variables and redeploy |
| EXT-05 | Missing `FIREBASE_SERVICE_ACCOUNT_DORMEX_SIT` GitHub secret | `deploy-firebase-hosting.yml` builds & tests cleanly but skips remote upload until configured | Add least-privilege Hosting service-account JSON to GitHub Actions secrets |
| EXT-06 | GitHub `main` already merged Dependabot PRs #3 & #4 | Workflow action SHA lines may differ when pushing local `.github/workflows/*` changes | Resolve any merge conflict favoring current validated 40-char SHAs |

## 2. Architecture & Codebase Gaps

| ID | Issue | Severity | Notes |
| --- | --- | --- | --- |
| GAP-01 | Firebase Hosting Spark serves static `dist/` only | High | `/api/*` serverless endpoints (`api/allocation/*`, `api/admin/*`, `api/cron/*`, `api/firebase-config.ts`) execute on Vercel (`dormex-sit-five.vercel.app`), NOT Firebase Hosting Spark. Upgrading to Blaze + Cloud Functions or configuring a reverse proxy/API base URL is required for single-origin Hosting + API. |
| GAP-02 | `src/App.tsx` not yet wired to `src/lib/firebaseClient.ts` | Medium | Client Firebase SDK loader & RTDB helpers exist and pass unit tests, while `App.tsx` still bootstraps via `/api/v1/auth/session` and `/api/state`. |
| GAP-03 | `src/components/RoleWorkspaces.tsx` endpoint mismatch | Medium | Workspace UI still calls Express-style routes (`/api/allocation/join-queue`, `/api/office/*`, etc.) rather than consolidated Vercel Functions. |
| GAP-04 | `firestore.rules` `isValidStringList` checks index `0` only | Low | Firestore CEL limitation without arbitrary iteration; full array validation enforced server-side. |
| GAP-05 | `oxlint` pre-existing unused-var warnings | Low | 0 errors, ~72 pre-existing unused-var warnings outside scope of this pass. |
| GAP-06 | `npm audit` reports 4 moderate advisories | Low | 0 critical, 0 high. Pinned `firebase-admin@13.10.0` (avoiding `14.7.0` `ERR_REQUIRE_ESM` between `jwks-rsa@4` and `jose@6`) keeps audit at 4 moderate / 0 high / 0 critical. |
